package milesight

import (
	"github.com/zc8-io/zc8/packages/go-parse/record"
)

// The EM300 family's environment channels (em-series/em300-th|sld|mcs/*-decoder.js read them alike): 01 75 battery,
// 03 67 temperature (int16 /10 °C), 04 68 humidity (/2 %), 20 ce one stored history point (8 bytes: skipped, history is
// not written). Each model adds its own channel: SLD 05 00 leak, MCS 06 00 magnet.
var em300Base = spec{{0x01, 0x75}: 1, {0x03, 0x67}: 2, {0x04, 0x68}: 1, {0x20, 0xCE}: 8, {0xFF, 0xE7}: 2, {0xFF, 0xE8}: 4}

func em300Spec(extra spec) spec {
	out := spec{}
	for k, v := range em300Base {
		out[k] = v
	}
	for k, v := range extra {
		out[k] = v
	}
	return out
}

func em300Env(e *emit, t TLV) bool {
	st := record.ST
	switch [2]byte{t.Channel, t.Type} {
	case [2]byte{0x01, 0x75}:
		e.f(st.BatteryLevel, float64(t.Data[0]))
	case [2]byte{0x03, 0x67}:
		e.f(st.AirTemp, float64(int16(le16(t.Data)))/10)
	case [2]byte{0x04, 0x68}:
		e.f(st.AirRH, float64(t.Data[0])/2)
	default:
		return false
	}
	return true
}
