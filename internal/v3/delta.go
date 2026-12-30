package v3

import (
	"context"
	"encoding/json"
	"fmt"
	"hash"
	"hash/fnv"
	"io"
	"sort"

	"agentmonitor/internal/entities"
	"agentmonitor/internal/work"
)

// PipelineKinds are the entity kinds the pipeline fills.
var PipelineKinds = []string{entities.KindPipeline, entities.KindLane, entities.KindTask, entities.KindJob}

// PipelineItems reads the pipeline as the page would get it and cuts it into
// entities: a lane (without its tasks), a task (without its steps, with its
// lane) and a job (a step, with its task). The rest of the document (counts,
// edges, source) is the one "pipeline" record, which also lists the lanes in
// the server's order; a lane lists its tasks (task_order) and a task its
// steps (step_order) the same way, so the document can be built again
// exactly. A record's fingerprint leaves out the fields that only follow the
// clock, so a job whose age grew is no change.
func (s *Service) PipelineItems(ctx context.Context) (map[entities.Key]entities.Item, error) {
	var raw []byte
	if s.o.Demo {
		b, err := json.Marshal(s.demoData(s.o.Now(), 0).pipelineJSON())
		if err != nil {
			return nil, err
		}
		raw = b
	} else {
		if s.o.Asys.Bin == "" {
			return map[entities.Key]entities.Item{}, nil
		}
		body, _, err := s.query(ctx, pipelineTTL, "pipeline", "--json")
		if err != nil {
			return nil, err
		}
		raw, _ = json.Marshal(body)
	}
	return pipelineItems(raw)
}

func pipelineItems(raw []byte) (map[entities.Key]entities.Item, error) {
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		return nil, err
	}
	lanes, _ := doc["lanes"].([]any)
	out := map[entities.Key]entities.Item{}
	laneOrder := []any{}
	for _, l := range lanes {
		lane, ok := l.(map[string]any)
		if !ok {
			continue
		}
		name, _ := lane["name"].(string)
		tasks, _ := lane["tasks"].([]any)
		delete(lane, "tasks")
		lane["task_order"] = cutTasks(out, name, tasks)
		put(out, entities.KindLane, name, lane)
		if name != "" {
			laneOrder = append(laneOrder, name)
		}
	}
	doc["lanes"] = laneOrder
	put(out, entities.KindPipeline, entities.PipelineID, doc)
	return out, nil
}

// cutTasks adds the task and job records of one lane and returns the task
// ids in the server's order.
func cutTasks(out map[entities.Key]entities.Item, lane string, tasks []any) []any {
	order := []any{}
	for _, t := range tasks {
		task, ok := t.(map[string]any)
		if !ok {
			continue
		}
		id, _ := task["task"].(string) // the pipeline's key for a task's id
		if id == "" {
			id, _ = task["id"].(string)
		}
		steps, _ := task["steps"].([]any)
		delete(task, "steps")
		task["lane"] = lane
		stepOrder := []any{}
		for _, st := range steps {
			step, ok := st.(map[string]any)
			if !ok {
				continue
			}
			job, _ := step["job"].(string)
			step["task"] = id
			put(out, entities.KindJob, job, step)
			if job != "" {
				stepOrder = append(stepOrder, job)
			}
		}
		task["step_order"] = stepOrder
		put(out, entities.KindTask, id, task)
		if id != "" {
			order = append(order, id)
		}
	}
	return order
}

// put adds one record: its JSON is made only when the fingerprint changed.
func put(out map[entities.Key]entities.Item, kind, id string, v map[string]any) {
	if id == "" {
		return
	}
	h := fnv.New64a()
	fingerprint(h, v)
	out[entities.Key{Kind: kind, ID: id}] = entities.Item{FP: h.Sum64(), Make: func() json.RawMessage {
		data, _ := json.Marshal(v)
		return data
	}}
}

// fingerprint feeds a decoded JSON value to h without encoding it: keys in
// order, the clock fields left out, each value with a mark of its type.
func fingerprint(h hash.Hash64, v any) {
	switch x := v.(type) {
	case map[string]any:
		keys := make([]string, 0, len(x))
		for k := range x {
			if !work.ClockKey(k) {
				keys = append(keys, k)
			}
		}
		sort.Strings(keys)
		h.Write([]byte{'{'})
		for _, k := range keys {
			_, _ = io.WriteString(h, k) // a hash takes all
			h.Write([]byte{':'})
			fingerprint(h, x[k])
			h.Write([]byte{','})
		}
		h.Write([]byte{'}'})
	case []any:
		h.Write([]byte{'['})
		for _, e := range x {
			fingerprint(h, e)
			h.Write([]byte{','})
		}
		h.Write([]byte{']'})
	case string:
		h.Write([]byte{'"'})
		_, _ = io.WriteString(h, x)
		h.Write([]byte{'"'})
	case float64:
		fmt.Fprint(h, x)
	case bool:
		fmt.Fprint(h, x)
	case nil:
		h.Write([]byte("null"))
	default:
		fmt.Fprintf(h, "%v", x)
	}
}
