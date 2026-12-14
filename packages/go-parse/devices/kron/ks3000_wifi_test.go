package kron

import "testing"

// Kron's MQTT manual rev 3.2 §5 example payload: one "data" entry of the programmed quantities. Anything else the meter
// publishes on the same topic (logs, command answers) yields no readings.
func TestParseKS3000WiFiReadsOnlyTheDataEntry(t *testing.T) {
	example := `[{"variable":"data","time":"2019-01-21 17:07:03","metadata":{"U0":220.00,"I0":5.00,"P1":0.00,"P2":0.00,"P3":0.00,"FP0":0.00,"EA":0.00,"CE":1}}]`
	recs := ParseKS3000WiFi(example, "dev", "KS3000_WIFI")
	// 8 symbols, all known: each one a reading, zeros included (P1-P3, FP0, EA are real 0s)
	if len(recs) != 8 {
		t.Fatalf("the manual's example yields its 8 readings, got %d", len(recs))
	}
	types := map[string]float64{}
	for _, r := range recs {
		types[r.SensorType] = *r.ValueFloat
	}
	if types["voltage_u_ll_avg"] != 220 || types["current_i_avg"] != 5 || types["error_code"] != 1 {
		t.Fatalf("values: %v", types)
	}
	if _, ok := types["energy_a_plus"]; !ok {
		t.Fatal("EA = 0 is a reading")
	}
	if _, ok := types["frequency"]; ok {
		t.Fatal("F1 wasn't sent: no reading")
	}
	if !recs[0].Timestamp.Equal(recs[0].Timestamp.UTC()) || recs[0].Timestamp.Format("2006-01-02 15:04:05") != "2019-01-21 17:07:03" {
		t.Fatalf("time is the payload's, UTC: %v", recs[0].Timestamp)
	}
	other := `[{"variable":"payload","value":"0442F8E6"}]`
	if got := ParseKS3000WiFi(other, "dev", "KS3000_WIFI"); len(got) != 0 {
		t.Fatalf("a non-data entry is not readings: %d", len(got))
	}
	if got := ParseKS3000WiFi(`{"999-999":{"id":"123456"}}`, "dev", "KS3000_WIFI"); len(got) != 0 {
		t.Fatal("an object is not readings")
	}
}
