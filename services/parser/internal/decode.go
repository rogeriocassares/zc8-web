// Decode: packages/go-parse/devices/registry.DecodeLNS wrapped to produce proto.SensorRecord
// instead of record.SensorDataRecord. Device model/submodel come from the device profile (set
// at provisioning), never guessed from the payload -- same rule services/input/mqtt follows
// per CLAUDE.md's decode chain.
package internal

import (
	"fmt"
	"math"
	"time"

	pgdir "github.com/zc8-io/zc8/packages/go-infra/postgres"
	"github.com/zc8-io/zc8/packages/go-parse/devices/registry"
	"github.com/zc8-io/zc8/packages/go-parse/record"
	proto "github.com/zc8-io/zc8/packages/go-proto"
)

// Decode runs the device's decoder once. envProvider is the frame's own provider as the adapter
// saw it (chirpstackv4, everynet, custom, http, ...) and wins over the device profile's -- so
// points migrated from services/input/mqtt keep the exact `provider` tag the direct path wrote.
// "custom" frames are raw JSON from direct-MQTT devices (registry.ParseCustom, which reads its own
// timestamp); everything else is binary for the LNS decoders.
func Decode(profile DeviceProfile, envProvider, deviceID string, port uint64, raw []byte, ts time.Time) ([]proto.SensorRecord, error) {
	provider := profile.Provider
	if envProvider != "" {
		provider = envProvider
	}
	var records []record.SensorDataRecord
	var ok bool
	if provider == "custom" {
		records, ok = registry.ParseCustom(profile.DeviceModel, profile.DeviceSubmodel, string(raw), deviceID)
	} else {
		records, ok = registry.DecodeLNS(profile.DeviceModel, profile.DeviceSubmodel, raw, deviceID, provider, port, ts)
	}
	if !ok {
		return nil, fmt.Errorf("no decoder for device_model=%q device_submodel=%q provider=%q", profile.DeviceModel, profile.DeviceSubmodel, provider)
	}
	for i := range records {
		records[i].Provider = provider
	}
	return toSensorRecords(resolveChannels(profile, records)), nil
}

// resolveChannels: Modbus readings (UC100/UC300) carry a channel number (+ value offset), not a sensor type -- what a
// channel is wired to is registry configuration (device_buses + modbus_channels). A configured channel gets its
// sensor's type and id, and its raw value converted to the type's unit (scale, a scale-exponent channel read on the same
// uplink, a transform: pgdir.ChannelSensor). Anything still without a sensor type (an unconfigured Modbus channel, a
// UC300 IO channel, a value whose exponent channel didn't come) is dropped and counted, never published with an empty
// sensor_type or in the wrong unit.
func resolveChannels(profile DeviceProfile, in []record.SensorDataRecord) []record.SensorDataRecord {
	raw := map[int]float64{} // channel -> its first value, for exponent channels
	for _, r := range in {
		if r.ModbusChannel > 0 && r.ModbusOffset == 0 {
			if v, ok := numeric(r); ok {
				raw[r.ModbusChannel] = v
			}
		}
	}
	out := in[:0]
	for _, r := range in {
		if r.SensorType == "" && r.ModbusChannel > 0 {
			if c, ok := profile.ModbusChannels[pgdir.ChannelKey{Channel: r.ModbusChannel, Offset: r.ModbusOffset}]; ok && c.SensorType != "" {
				conv, ok := convertChannel(r, c, raw)
				if !ok {
					mUnresolved.Inc("exponent")
					continue
				}
				r = conv
				r.SensorType, r.SensorID = c.SensorType, c.SensorID
			}
		}
		if r.SensorType == "" {
			kind := "modbus"
			if r.IOChannel > 0 {
				kind = "io"
			}
			mUnresolved.Inc(kind)
			continue
		}
		out = append(out, r)
	}
	return out
}

func numeric(r record.SensorDataRecord) (float64, bool) {
	switch {
	case r.ValueFloat != nil:
		return *r.ValueFloat, true
	case r.ValueInt != nil:
		return float64(*r.ValueInt), true
	}
	return 0, false
}

// convertChannel: raw register value -> the sensor type's unit. Untouched when the channel has no conversion.
func convertChannel(r record.SensorDataRecord, c pgdir.ChannelSensor, raw map[int]float64) (record.SensorDataRecord, bool) {
	if (c.Scale == 0 || c.Scale == 1) && c.ExpChannel == 0 && c.Transform == "" {
		return r, true
	}
	v, ok := numeric(r)
	if !ok {
		return r, true // a coil / discrete input: nothing to scale
	}
	if c.Scale != 0 {
		v *= c.Scale
	}
	if c.ExpChannel > 0 {
		e, ok := raw[c.ExpChannel]
		if !ok {
			return r, false
		}
		v *= math.Pow(10, e)
	}
	switch c.Transform {
	case "pf4q": // Schneider PM5500 4Q_FP_PF: > 1 -> 2 - v, < -1 -> -2 - v (leading); else v (lagging)
		if v > 1 {
			v = 2 - v
		} else if v < -1 {
			v = -2 - v
		}
	}
	r.ValueType, r.ValueFloat, r.ValueInt = "float", &v, nil
	return r, true
}

func toSensorRecords(records []record.SensorDataRecord) []proto.SensorRecord {
	out := make([]proto.SensorRecord, len(records))
	for i, r := range records {
		out[i] = proto.SensorRecord{
			SensorType:  r.SensorType,
			ValueType:   r.ValueType,
			ValueFloat:  r.ValueFloat,
			ValueInt:    r.ValueInt,
			ValueBool:   r.ValueBool,
			DeviceModel: r.DeviceModel,
			Provider:    r.Provider,
			SensorID:    r.SensorID,
			AssetID:     r.AssetID,
			DevEUI:      r.DevEUI,
		}
	}
	return out
}
