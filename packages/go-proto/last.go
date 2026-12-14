package proto

import "time"

// Merge folds one decoded message (its records, all read at msg.Timestamp) into the device's
// LAST state: per sensor type, the newer reading wins, so out-of-order messages from several
// parser replicas or a backfill never overwrite fresher values, and types a message doesn't carry
// keep their last value. Returns false when nothing changed (no write needed).
//
// A record attributed to a sensor (a UC100 channel, D109) is kept per sensor: one controller reading two
// meters sends two energy_a_plus records, one per meter, and both stay (key and Times "{type}@{sensor id}").
func (cur LastState) Merge(msg LastState) (LastState, bool) {
	times := make(map[string]time.Time, len(cur.Records)+len(msg.Records))
	byKey := make(map[string]SensorRecord, len(cur.Records)+len(msg.Records))
	order := make([]string, 0, len(cur.Records)+len(msg.Records))
	for _, r := range cur.Records {
		k := LastKey(r)
		t, ok := cur.Times[k]
		if !ok {
			t, ok = cur.Times[r.SensorType] // written before per-sensor keys
		}
		if !ok {
			t = cur.Timestamp
		}
		if _, seen := byKey[k]; !seen {
			order = append(order, k)
		}
		byKey[k] = r
		times[k] = t
	}
	changed := false
	for _, r := range msg.Records {
		k := LastKey(r)
		t, seen := times[k]
		if seen && !msg.Timestamp.After(t) {
			continue
		}
		if !seen {
			order = append(order, k)
		}
		byKey[k] = r
		times[k] = msg.Timestamp
		changed = true
	}
	if !changed {
		return cur, false
	}
	next := LastState{Timestamp: cur.Timestamp, Records: make([]SensorRecord, 0, len(order)), Times: times}
	if msg.Timestamp.After(next.Timestamp) {
		next.Timestamp = msg.Timestamp
	}
	for _, k := range order {
		next.Records = append(next.Records, byKey[k])
	}
	return next, true
}

// LastKey: a record's key in LAST -- its sensor type, or "{type}@{sensor id}" when it is attributed to a sensor.
func LastKey(r SensorRecord) string {
	if r.SensorID != "" {
		return r.SensorType + "@" + r.SensorID
	}
	return r.SensorType
}
