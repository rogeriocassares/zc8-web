// Per-model channel tables (D153). ParseMilesightTLV reads every model through ONE (channel, type) -> length table,
// which breaks when two models use the same pair with different lengths (see channelTypeOverride's note). The models
// added from D153 on read through their own table instead: parseSpec(payload, spec) knows only that model's channels
// (from its decoder.js) plus the device-information channels every Milesight model shares, and stops at anything else
// (a downlink reply, a newer firmware's channel) -- what it read before that point is still decoded.
package milesight

import (
	"log"
	"time"

	"github.com/zc8-io/zc8/packages/go-parse/record"
)

type spec map[[2]byte]int

// The device-information channels (0xFF ...) every Milesight decoder.js reads the same way.
var infoLengths = spec{
	{0xFF, 0x01}: 1, // ipso version
	{0xFF, 0x09}: 2, // hardware version
	{0xFF, 0x0A}: 2, // firmware version
	{0xFF, 0xFF}: 2, // tsl version
	{0xFF, 0x08}: 6, // serial number (6 bytes)
	{0xFF, 0x16}: 8, // serial number (8 bytes)
	{0xFF, 0x0F}: 1, // lorawan class
	{0xFF, 0xFE}: 1, // reset event
	{0xFF, 0x0B}: 1, // device status
}

func parseSpec(payload []byte, s spec) []TLV {
	var out []TLV
	for i := 0; i+1 < len(payload); {
		key := [2]byte{payload[i], payload[i+1]}
		l, ok := s[key]
		if !ok {
			l, ok = infoLengths[key]
		}
		if !ok {
			log.Printf("[milesight] unknown (ch=0x%02X type=0x%02X) -- stopping", key[0], key[1])
			break
		}
		i += 2
		if i+l > len(payload) {
			log.Printf("[milesight] truncated at offset %d (need %d bytes)", i, l)
			break
		}
		out = append(out, TLV{Channel: key[0], Type: key[1], Data: payload[i : i+l]})
		i += l
	}
	return out
}

// emit collects one uplink's readings for a model.
type emit struct {
	dm, deviceID, provider string
	ts                     time.Time
	out                    []record.SensorDataRecord
}

func newEmit(dm, deviceID, provider string, ts time.Time) *emit {
	return &emit{dm: dm, deviceID: deviceID, provider: provider, ts: ts}
}
func (e *emit) f(t string, v float64) {
	e.out = append(e.out, record.NewFloat(t, e.dm, e.deviceID, e.provider, v, e.ts))
}
func (e *emit) i(t string, v int64) {
	e.out = append(e.out, record.NewInt(t, e.dm, e.deviceID, e.provider, v, e.ts))
}
func (e *emit) b(t string, v bool) {
	e.out = append(e.out, record.NewBool(t, e.dm, e.deviceID, e.provider, v, e.ts))
}

// indexed: the last reading belongs to position idx of its type (a WS558 line, a WS156 button).
func (e *emit) indexed(idx int) {
	e.out[len(e.out)-1].DeviceIndex = idx
}

// temp16: a signed 0.1 °C temperature, or no reading for the sensor-error sentinels (0xFFFD no sensor, 0xFFFF error).
func temp16(d []byte) (float64, bool) {
	if u := le16(d); u == 0xFFFD || u == 0xFFFF {
		return 0, false
	}
	return float64(int16(le16(d))) / 10, true
}
