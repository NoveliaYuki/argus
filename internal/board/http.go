package board

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
)

// Router is what the board registers its two endpoints on (the program's
// server).
type Router interface {
	Handle(pattern string, h http.Handler)
	HandleAction(pattern string, h http.Handler)
}

// Register adds the board's endpoints:
//
//	GET  /api/board/card?project=<key>&id=<ID>   one card whole (read only)
//	POST /api/board/action                       the owner's reorder, hold, release,
//	                                             move and reject (with the session token)
func (s *Service) Register(r Router) {
	r.Handle("GET /api/board/card", http.HandlerFunc(s.handleCard))
	r.HandleAction("POST /api/board/action", http.HandlerFunc(s.handleAction))
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	b, err := json.Marshal(v)
	if err != nil {
		http.Error(w, "internal error", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	w.Write(b)
}

func (s *Service) handleCard(w http.ResponseWriter, r *http.Request) {
	project, id := r.URL.Query().Get("project"), r.URL.Query().Get("id")
	if !idRe.MatchString(project) || !idRe.MatchString(id) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "project and id must be the card's project and id"})
		return
	}
	d, err := s.Detail(project, id)
	switch {
	case errors.Is(err, ErrNotFound):
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "the board does not hold that card"})
	case err != nil:
		writeJSON(w, http.StatusUnprocessableEntity, map[string]string{"error": clean(err.Error(), 300)})
	default:
		writeJSON(w, http.StatusOK, d)
	}
}

func (s *Service) handleAction(w http.ResponseWriter, r *http.Request) {
	body, err := io.ReadAll(r.Body)
	if err != nil {
		writeJSON(w, http.StatusRequestEntityTooLarge, Result{Message: "The request is too large."})
		return
	}
	var a Action
	dec := json.NewDecoder(bytes.NewReader(body))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&a); err != nil {
		writeJSON(w, http.StatusBadRequest, Result{Message: "The request is not the owner's action (action, project, card and where to)."})
		return
	}
	res, code := s.Run(r.Context(), a)
	writeJSON(w, code, res)
}
