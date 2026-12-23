package milesight

import (
	"time"

	"github.com/zc8-io/zc8/packages/go-parse/record"
)

// WS501 smart wall switch (one gang), ws-series/ws501/ws501-decoder.js: ff 29 = switch state (bit 0) + whether it
// changed (bit 4); ff 2b = the function key was pressed (nothing to write). The v4 hardware (ws501-v4-decoder.js) adds
// metering with its own scales -- voltage V, power W, power factor %, power consumption kWh, current A (its codec.json)
// -- and keeps ff 29, so both read here; v4's alarm and collect-error channels are skipped.
var specWS501 = spec{
	{0xFF, 0x29}: 1, {0xFF, 0x2B}: 1,
	{0x03, 0x74}: 2, {0x04, 0x80}: 4, {0x05, 0x81}: 1, {0x06, 0x83}: 4, {0x07, 0xC9}: 2,
	{0x87, 0xC9}: 3, {0x88, 0x29}: 1, {0x89, 0xDF}: 1,
	{0xB3, 0x74}: 1, {0xB4, 0x80}: 1, {0xB5, 0x81}: 1, {0xB6, 0x83}: 1, {0xB7, 0xC9}: 1,
}

func decodeWS501(entries []TLV, deviceID, provider string, ts time.Time) []record.SensorDataRecord {
	st := record.ST
	e := newEmit("ws501", deviceID, provider, ts)
	for _, t := range entries {
		switch [2]byte{t.Channel, t.Type} {
		case [2]byte{0xFF, 0x29}:
			e.b(st.SwitchStatus, t.Data[0]&1 == 1)
		case [2]byte{0x03, 0x74}:
			e.f(st.VoltageULNAvg, float64(le16(t.Data)))
		case [2]byte{0x04, 0x80}:
			e.f(st.PowerPTotal, float64(le32(t.Data)))
		case [2]byte{0x05, 0x81}:
			e.f(st.PowerFactor, float64(t.Data[0])/100)
		case [2]byte{0x06, 0x83}:
			e.f(st.EnergyAPlus, float64(le32(t.Data)))
		case [2]byte{0x07, 0xC9}:
			e.f(st.CurrentIAvg, float64(le16(t.Data)))
		}
	}
	return e.out
}

// DecodeWS501 decodes WS501 binary payloads from LoRaWAN uplinks.
func DecodeWS501(payload []byte, deviceID, provider string, ts time.Time) []record.SensorDataRecord {
	return decodeWS501(parseSpec(payload, specWS501), deviceID, provider, ts)
}
