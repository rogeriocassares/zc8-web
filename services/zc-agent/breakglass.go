package main

// D120: a sign-in at the site that did not come through the managing platform (the site's local break-glass admin)
// is recorded by the site's API; every heartbeat this agent collects the new ones (GET {ZC_LOCAL_API_URL}/api/site/break-glass
// with ZC_LOCAL_TOKEN -- the API marks them reported as it hands them over) and sends each to the platform as a
// "break_glass" event, which alerts on it. Collected only while connected, so a use made offline is reported on reconnect.

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"time"
)

type breakGlassUse struct {
	Email string `json:"email"`
	At    string `json:"at"`
	IP    string `json:"ip"`
}

func (a *agent) reportBreakGlass(ctx context.Context) {
	token := env("ZC_LOCAL_TOKEN", "")
	if token == "" || a.nc == nil || !a.nc.IsConnected() {
		return
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimRight(env("ZC_LOCAL_API_URL", "http://api:3333"), "/")+"/api/site/break-glass", nil)
	req.Header.Set("authorization", "Bearer "+token)
	r, err := http.DefaultClient.Do(req)
	if err != nil {
		return // the site's API is starting or down: next beat
	}
	defer r.Body.Close()
	if r.StatusCode != http.StatusOK {
		return // an older site API without the route
	}
	var out struct {
		Uses []breakGlassUse `json:"uses"`
	}
	if json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&out) != nil {
		return
	}
	for _, u := range out.Uses {
		a.log.Warn("break-glass sign-in at this site", "email", u.Email, "at", u.At)
		a.event(map[string]any{"type": "break_glass", "email": u.Email, "at": u.At, "ip": u.IP})
	}
}
