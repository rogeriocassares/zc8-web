package internal

import (
	"math"
	"testing"
	"time"

	pgdir "github.com/zc8-io/zc8/packages/go-infra/postgres"
	"github.com/zc8-io/zc8/packages/go-parse/record"
)

// Frames migrated from services/input/mqtt must decode exactly like the direct path did:
// the frame's provider wins over the profile's, and "custom" frames are JSON.
func TestDecodeProviderAndCustom(t *testing.T) {
	ts := time.Date(2026, 11, 13, 12, 0, 0, 0, time.UTC)

	// WS101 binary via an LNS provider: provider tag = the frame's, not the profile's.
	lns := DeviceProfile{DeviceModel: "ws101", Provider: "lorawan"}
	recs, err := Decode(lns, "chirpstackv4", "dev1", 85, []byte{0x01, 0x75, 0x5a}, ts)
	if err != nil || len(recs) == 0 {
		t.Fatalf("ws101: %v %v", recs, err)
	}
	for _, r := range recs {
		if r.Provider != "chirpstackv4" {
			t.Fatalf("provider = %q, want chirpstackv4", r.Provider)
		}
	}

	// No envelope provider: the profile's applies (device-sim publishing directly).
	recs, _ = Decode(lns, "", "dev1", 85, []byte{0x01, 0x75, 0x5a}, ts)
	if len(recs) == 0 || recs[0].Provider != "lorawan" {
		t.Fatalf("fallback provider: %+v", recs)
	}

	// KS3000 WiFi: direct-MQTT JSON through ParseCustom (Kron MQTT manual rev 3.2 §4: variable is always "data").
	wifi := DeviceProfile{DeviceModel: "ks3000_wifi", Provider: "ip"}
	msg := `[{"variable":"data","time":"2026-11-13 12:00:00","metadata":{"U0":220.5,"I0":1.5,"F1":60}}]`
	recs, err = Decode(wifi, "custom", "dev2", 0, []byte(msg), ts)
	if err != nil || len(recs) == 0 {
		t.Fatalf("ks3000_wifi custom: %v %v", recs, err)
	}
	if recs[0].Provider != "custom" {
		t.Fatalf("custom provider = %q", recs[0].Provider)
	}

	// Unknown model: an error, never a silent drop.
	if _, err := Decode(DeviceProfile{DeviceModel: "nope"}, "chirpstackv4", "x", 1, []byte{1}, ts); err == nil {
		t.Fatal("unknown model decoded")
	}
}

// Modbus channels resolve from the registry; unconfigured channels and IO channels are dropped, never published
// with an empty sensor_type (what the legacy MQTT writer did before D85 deleted it).
func TestResolveChannels(t *testing.T) {
	f := func(v float64) *float64 { return &v }
	prof := DeviceProfile{ModbusChannels: map[pgdir.ChannelKey]pgdir.ChannelSensor{{Channel: 1}: {SensorType: "voltage", SensorID: "s1"}}}
	in := []record.SensorDataRecord{
		{ModbusChannel: 1, ValueType: "float", ValueFloat: f(225.1)},
		{ModbusChannel: 2, ValueType: "float", ValueFloat: f(3)},
		{IOChannel: 3, ValueType: "float", ValueFloat: f(1)},
		{SensorType: "air_temp", ValueType: "float", ValueFloat: f(21)},
	}
	out := resolveChannels(prof, in)
	if len(out) != 2 || out[0].SensorType != "voltage" || out[0].SensorID != "s1" || out[1].SensorType != "air_temp" {
		t.Fatalf("got %+v", out)
	}
}

// Meter profiles (apps/api src/modbus/profiles): the second value of a quantity-2 channel, kW -> W, a PM800 scale
// exponent read on the same uplink, the PM5500's 4-quadrant power factor. Values from real uplinks.
func TestResolveChannelsConversions(t *testing.T) {
	f := func(v float64) *float64 { return &v }
	i := func(v int64) *int64 { return &v }
	prof := DeviceProfile{ModbusChannels: map[pgdir.ChannelKey]pgdir.ChannelSensor{
		{Channel: 3, Offset: 1}: {SensorType: "current_in", SensorID: "in"},
		{Channel: 4}:            {SensorType: "power_p_total", SensorID: "p", Scale: 1000},
		{Channel: 5}:            {SensorType: "power_factor", SensorID: "pf", Transform: "pf4q"},
		{Channel: 6}:            {SensorType: "current_i_avg", SensorID: "i", ExpChannel: 7},
		{Channel: 8}:            {SensorType: "voltage_u_ll_avg", SensorID: "u", ExpChannel: 9}, // 9 missing from this uplink
	}}
	in := []record.SensorDataRecord{
		{ModbusChannel: 3, ValueType: "float", ValueFloat: f(121.3)},
		{ModbusChannel: 3, ModbusOffset: 1, ValueType: "float", ValueFloat: f(0.5)},
		{ModbusChannel: 4, ValueType: "float", ValueFloat: f(-0.004597674)},
		{ModbusChannel: 5, ValueType: "float", ValueFloat: f(1.2)},
		{ModbusChannel: 6, ValueType: "int", ValueInt: i(1234)},
		{ModbusChannel: 7, ValueType: "int", ValueInt: i(-1)},
		{ModbusChannel: 8, ValueType: "int", ValueInt: i(2200)},
	}
	out := resolveChannels(prof, in)
	got := map[string]float64{}
	for _, r := range out {
		got[r.SensorID] = *r.ValueFloat
	}
	want := map[string]float64{"in": 0.5, "p": -4.597674, "pf": 0.8, "i": 123.4}
	if len(got) != len(want) {
		t.Fatalf("got %v, want %v (the voltage without its exponent must be dropped)", got, want)
	}
	for k, v := range want {
		if math.Abs(got[k]-v) > 1e-6 {
			t.Fatalf("%s = %v, want %v", k, got[k], v)
		}
	}
}
