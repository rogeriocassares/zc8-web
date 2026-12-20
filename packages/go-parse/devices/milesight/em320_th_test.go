package milesight

import (
	"testing"
	"time"
)

// Frames built from Milesight's em320-th / em320-th-v3 decoder.js pairs.
func TestEM320TH(t *testing.T) {
	ts := time.Unix(1_800_000_000, 0)
	// v1: battery 100 %, temperature 27.2 °C (0x0110), humidity 48 % (0x60 ÷2)
	v1 := []byte{0x01, 0x75, 0x64, 0x03, 0x67, 0x10, 0x01, 0x04, 0x68, 0x60}
	r := DecodeEM320TH(v1, "d", "chirpstack", ts)
	want := map[string]float64{"battery_level": 100, "air_temp": 27.2, "air_rh": 48}
	if len(r) != 3 {
		t.Fatalf("v1: %d readings", len(r))
	}
	for _, x := range r {
		if x.ValueFloat == nil || *x.ValueFloat != want[x.SensorType] || x.DeviceModel != "em320" {
			t.Fatalf("v1 %s = %v (%s)", x.SensorType, x.ValueFloat, x.DeviceModel)
		}
	}
	// v3: negative temperature -3.5 °C (0xFFDD), humidity 55.3 % (0x0229 ÷10) as uint16, then a temperature threshold alarm 30.0
	v3 := []byte{0x03, 0x67, 0xDD, 0xFF, 0x04, 0x9A, 0x29, 0x02, 0x83, 0x67, 0x2C, 0x01, 0x02}
	r = DecodeEM320TH(v3, "d", "chirpstack", ts)
	if len(r) != 3 || *r[0].ValueFloat != -3.5 || *r[1].ValueFloat != 55.3 || *r[2].ValueFloat != 30 {
		t.Fatalf("v3: %+v", r)
	}
	// error sentinels are no reading
	if r := DecodeEM320TH([]byte{0x03, 0x67, 0x01, 0x80, 0x04, 0x9A, 0xFF, 0xFF}, "d", "x", ts); len(r) != 0 {
		t.Fatalf("sentinels: %+v", r)
	}
}
