package kron

import (
	"testing"
	"time"

	"github.com/zc8-io/zc8/packages/go-parse/record"
)

// Pulse inputs and the relay (Kron LoRa manual rev 1.6 §3 ids, MQTT manual rev 3.2 §4 symbols): counters are integers,
// input and output states booleans; the relay is output 1.
func TestKS3000PulseInputsAndRelay(t *testing.T) {
	ts := time.Unix(1_800_000_000, 0)
	// KS-3000 (F2), fw, no special code (FF), timestamp; EDP1 = 1234 (0x449A40..), EDPS1 = 1, SDS1 = 1, EDP2 = 0
	lora := []byte{0xF2, 0x0A, 0xFF, 0x80, 0x7B, 0xBB, 0x5F, 0x24, 0x44, 0x9A, 0x40, 0x27, 0x3F, 0x80, 0x00, 0x2A, 0x3F, 0x80, 0x00, 0x25, 0x00, 0x00, 0x00}
	check := func(name string, recs []record.SensorDataRecord) {
		t.Helper()
		got := map[string]record.SensorDataRecord{}
		for _, r := range recs {
			got[r.SensorType] = r
		}
		if r, ok := got["c1_count"]; !ok || r.ValueInt == nil || *r.ValueInt != 1234 {
			t.Fatalf("%s: c1_count = %+v", name, r)
		}
		if r, ok := got["c2_count"]; !ok || r.ValueInt == nil || *r.ValueInt != 0 {
			t.Fatalf("%s: c2_count 0 is a reading: %+v", name, r)
		}
		if r, ok := got["c1_state"]; !ok || r.ValueBool == nil || !*r.ValueBool {
			t.Fatalf("%s: c1_state = %+v", name, r)
		}
		if r, ok := got["digital_output"]; !ok || r.ValueBool == nil || !*r.ValueBool || r.DeviceIndex != 1 {
			t.Fatalf("%s: digital_output = %+v", name, r)
		}
	}
	check("lora", decodeKS3000LORA(lora, "d", "chirpstack", ts))
	wifi := `[{"variable":"data","time":"2026-12-17T10:00:00","metadata":{"EDP1":1234,"EDP2":0,"EDP1S":1,"OUT1S":"ON","EA":10.5}}]`
	recs := parseKS3000WiFi(wifi, "d", "ks3000")
	check("wifi", recs)
	for _, r := range parseKS3000WiFi(`[{"variable":"data","metadata":{"OUT1S":"OFF"}}]`, "d", "ks3000") {
		if r.SensorType == "digital_output" && (r.ValueBool == nil || *r.ValueBool) {
			t.Fatalf("OUT1S OFF = %+v", r)
		}
	}
}
