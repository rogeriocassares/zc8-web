// Package kron parses and decodes Kron payloads.
//
// Naming pattern:
//   - Parse*  = JSON payload parsing
//   - Decode* = binary payload decoding
package kron

import (
	"log"
	"math"
	"sort"
	"strings"
	"time"

	"github.com/zc8-io/zc8/packages/go-parse/record"
)

type Message struct {
	Variable string         `json:"variable"`
	Time     string         `json:"time"`
	Metadata map[string]any `json:"metadata"`
}

type jsonParser func(string, string, string) []record.SensorDataRecord
type binaryDecoder func([]byte, string, string, time.Time) []record.SensorDataRecord

var jsonParsers = map[string]jsonParser{
	"KS3000_WIFI": parseKS3000WiFi,
}

var binaryDecoders = map[string]binaryDecoder{
	"KS3000_LORA": decodeKS3000LORA,
}

func parserKey(model, submodel string) string {
	if submodel == "" {
		return strings.ToUpper(model)
	}
	return strings.ToUpper(model) + "_" + strings.ToUpper(submodel)
}

// wifiSymbols: the KS-3000 MQTT JSON's quantity symbols (Kron's "Konect/KS-3000 - IoT - Protocolo MQTT" rev 3.2 §4
// table, the ones the KS-3000 sends) -> zc8 sensor types, the same types the LoRa decoder gives the same quantities.
// Units as the manual's table: V, A, Hz, W, var, VA, kWh, kvarh, kVAh. Pulse inputs 1-2 (EDPn = counter, EDPnS = state
// 1/0) and digital output 1 (OUT1S = "ON"/"OFF", the relay); EDP3 and OUT2S are the Konect's only. Symbols without a zc8
// sensor type (demands, pulse durations, per-phase energies) are not read.
var wifiSymbols = map[string]string{
	"U0": record.ST.VoltageULLAvg, "U12": record.ST.VoltageU12, "U23": record.ST.VoltageU23, "U31": record.ST.VoltageU31,
	"U1": record.ST.VoltageU1, "U2": record.ST.VoltageU2, "U3": record.ST.VoltageU3,
	"I0": record.ST.CurrentIAvg, "IN": record.ST.CurrentIN, "I1": record.ST.CurrentI1, "I2": record.ST.CurrentI2, "I3": record.ST.CurrentI3,
	"F1": record.ST.Frequency,
	"P0": record.ST.PowerPTotal, "P1": record.ST.PowerP1, "P2": record.ST.PowerP2, "P3": record.ST.PowerP3,
	"Q0": record.ST.PowerQTotal, "Q1": record.ST.PowerQ1, "Q2": record.ST.PowerQ2, "Q3": record.ST.PowerQ3,
	"S0": record.ST.PowerSTotal, "S1": record.ST.PowerS1, "S2": record.ST.PowerS2, "S3": record.ST.PowerS3,
	"FP0": record.ST.PowerFactor, "FP1": record.ST.PowerFactor1, "FP2": record.ST.PowerFactor2, "FP3": record.ST.PowerFactor3,
	"HORIM": record.ST.Horimetre,
	"EA":    record.ST.EnergyAPlus, "ER": record.ST.EnergyQPlus, "EAN": record.ST.EnergyAMinus, "ERN": record.ST.EnergyQMinus, "ES": record.ST.EnergySTotal,
	"CE":   record.ST.ErrorCode,
	"EDP1": record.ST.C1Count, "EDP2": record.ST.C2Count, "EDP1S": record.ST.C1State, "EDP2S": record.ST.C2State,
	"OUT1S": record.ST.DigitalOutput,
}

// ks3000Record: counters as integers, input / output states as booleans, everything else as the float it is.
func ks3000Record(st, dm, deviceID, provider string, v float64, ts time.Time) record.SensorDataRecord {
	switch st {
	case record.ST.C1Count, record.ST.C2Count:
		return record.NewInt(st, dm, deviceID, provider, int64(math.Round(v)), ts)
	case record.ST.C1State, record.ST.C2State, record.ST.DigitalOutput:
		r := record.NewBool(st, dm, deviceID, provider, v != 0, ts)
		if st == record.ST.DigitalOutput {
			r.DeviceIndex = 1
		}
		return r
	}
	return record.NewFloat(st, dm, deviceID, provider, v, ts)
}

// symbolValue: a number, or the manual's "ON" / "OFF" for an output's state.
func symbolValue(v any) (float64, bool) {
	switch x := v.(type) {
	case float64:
		return x, true
	case string:
		switch strings.ToUpper(strings.TrimSpace(x)) {
		case "ON", "1":
			return 1, true
		case "OFF", "0":
			return 0, true
		}
	}
	return 0, false
}

// buildRecords: one reading per known symbol the message carries (a 0 is a reading; a symbol it doesn't carry is none),
// in a stable order.
func buildRecords(md map[string]any, dm, deviceID, provider string, ts time.Time) []record.SensorDataRecord {
	keys := make([]string, 0, len(md))
	for k := range md {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	var out []record.SensorDataRecord
	for _, k := range keys {
		st, ok := wifiSymbols[k]
		if !ok {
			continue
		}
		v, ok := symbolValue(md[k])
		if !ok {
			continue
		}
		out = append(out, ks3000Record(st, dm, deviceID, provider, v, ts))
	}
	return out
}

// Parse routes a JSON payload to the registered Kron parser.
func Parse(deviceModel, deviceSubmodel, message, deviceID string) []record.SensorDataRecord {
	parser, ok := jsonParsers[parserKey(deviceModel, deviceSubmodel)]
	if !ok {
		log.Printf("[kron] no JSON parser registered for model %s submodel %s", deviceModel, deviceSubmodel)
		return nil
	}
	return parser(message, deviceID, deviceModel)
}

// Decode routes a binary payload to the registered Kron decoder.
func Decode(deviceModel, deviceSubmodel string, payload []byte, deviceID, provider string, ts time.Time) []record.SensorDataRecord {
	decoder, ok := binaryDecoders[parserKey(deviceModel, deviceSubmodel)]
	if !ok {
		log.Printf("[kron] no binary decoder registered for model %s submodel %s", deviceModel, deviceSubmodel)
		return nil
	}
	return decoder(payload, deviceID, provider, ts)
}
