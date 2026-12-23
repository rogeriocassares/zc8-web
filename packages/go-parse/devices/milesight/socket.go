package milesight

import (
	"github.com/zc8-io/zc8/packages/go-parse/record"
)

// The metering channels Milesight's switches and sockets share (WS558, WS513, WS523: their decoder.js read them
// alike): voltage /10 V, active power W, power factor %, power consumption Wh, current mA.
var meterChannels = spec{{0x03, 0x74}: 2, {0x04, 0x80}: 4, {0x05, 0x81}: 1, {0x06, 0x83}: 4, {0x07, 0xC9}: 2}

func withMeter(s spec) spec {
	out := spec{}
	for k, v := range meterChannels {
		out[k] = v
	}
	for k, v := range s {
		out[k] = v
	}
	return out
}

// meterReading writes one metering channel; false when t is not one.
func meterReading(e *emit, t TLV) bool {
	st := record.ST
	switch [2]byte{t.Channel, t.Type} {
	case [2]byte{0x03, 0x74}:
		e.f(st.VoltageULNAvg, float64(le16(t.Data))/10)
	case [2]byte{0x04, 0x80}:
		e.f(st.PowerPTotal, float64(le32(t.Data)))
	case [2]byte{0x05, 0x81}:
		e.f(st.PowerFactor, float64(t.Data[0])/100)
	case [2]byte{0x06, 0x83}:
		e.f(st.EnergyAPlus, float64(le32(t.Data))/1000)
	case [2]byte{0x07, 0xC9}:
		e.f(st.CurrentIAvg, float64(le16(t.Data))/1000)
	default:
		return false
	}
	return true
}
