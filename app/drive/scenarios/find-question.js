// Opens the first task that waits for an answer.
const pipe = await (await fetch('/api/v3/pipeline')).json();
const tasks = (pipe.lanes || []).flatMap((l) => l.tasks || []);
const task = tasks.find((t) => t.needs_owner);
if (!task) return { waiting: 0, keys: Object.keys(pipe) };
location.hash = '#/agents/task/' + task.task;
return { waiting: tasks.filter((t) => t.needs_owner).length, task: task.task };
