package milesight

import (
	"time"

	"github.com/zc8-io/zc8/packages/go-parse/record"
)

// CT101 smart current transformer, ct-series/ct101(-v2)/ct101-decoder.js (v2 adds 10 63 and 13 75, so one table reads
// both): 03 97 total current /100 (uint32), 04 98 current /100 A (0xFFFF = sensor error), 09 67 temperature, 10 63
// kWh /100, 84 98 current alarm = max, min, current (/100 A) + alarm type.
var specCT101 = spec{
	{0x03, 0x97}: 4, {0x04, 0x98}: 2, {0x09, 0x67}: 2, {0x10, 0x63}: 4, {0x13, 0x75}: 1,
	{0x84, 0x98}: 7, {0x89, 0x67}: 3,
}

func decodeCT101(entries []TLV, deviceID, provider string, ts time.Time) []record.SensorDataRecord {
	st := record.ST
	e := newEmit("ct101", deviceID, provider, ts)
	for _, t := range entries {
		switch [2]byte{t.Channel, t.Type} {
		case [2]byte{0x03, 0x97}:
			e.f(st.CurrentTotal, float64(le32(t.Data))/100)
		case [2]byte{0x04, 0x98}:
			if u := le16(t.Data); u != 0xFFFF {
				e.f(st.CurrentIAvg, float64(u)/100)
			}
		case [2]byte{0x84, 0x98}:
			e.f(st.CurrentIAvg, float64(le16(t.Data[4:6]))/100)
		case [2]byte{0x09, 0x67}, [2]byte{0x89, 0x67}:
			if v, ok := temp16(t.Data); ok {
				e.f(st.InternalTemp, v)
			}
		case [2]byte{0x10, 0x63}:
			e.f(st.EnergyAPlus, float64(le32(t.Data))/100)
		}
	}
	return e.out
}

// DecodeCT101 decodes CT101 binary payloads from LoRaWAN uplinks.
func DecodeCT101(payload []byte, deviceID, provider string, ts time.Time) []record.SensorDataRecord {
	return decodeCT101(parseSpec(payload, specCT101), deviceID, provider, ts)
}
