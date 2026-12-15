package internal

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/nats-io/nats.go"
	"github.com/nats-io/nats.go/jetstream"

	"github.com/zc8-io/zc8/packages/go-parse/devices/registry"
	proto "github.com/zc8-io/zc8/packages/go-proto"
)

// KronBridge: Kron KS-3000 Wi-Fi meters are their own MQTT client on NATS's MQTT listener (DECISIONS.md D109). A meter
// logs in with its zm1_ token (services/nats-auth lets it publish only kron/{device} and read only its command topic)
// and publishes Kron's JSON there; the KRON stream stores kron.{device} and this durable consumer "kron":
//
//  1. wraps each message into an ingest envelope (provider "custom": services/parser decodes it with the KS3000_WIFI
//     parser, which reads only the "data" entry -- the meter's logs and command answers share the topic);
//  2. records which sensor types a readings message carried (lns.meter_uplinks: the command engine's verification);
//  3. right after a readings message -- the meter is connected now, and with a send interval of 10 minutes or more
//     only now -- publishes the device's oldest queued command (lns.meter_commands) on its command topic
//     ks-01/{serial}/reply (Kron's MQTT manual rev 3.2 §7.1). One per message: a selection reboots the meter.
type KronBridge struct {
	NC   *nats.Conn
	JS   jetstream.JetStream
	Pool *pgxpool.Pool
}

const kronModel = "ks3000_wifi"

// commandTopic: the only topics the bridge publishes to (its NATS user may publish ks-01.*.reply only).
var commandTopic = regexp.MustCompile(`^ks-01/[0-9A-Za-z]{1,20}/reply$`)

// KronSubject parses kron.{device} (pure; kron_test.go).
func KronSubject(subject string) (device string, ok bool) {
	parts := strings.Split(subject, ".")
	if len(parts) != 2 || parts[0] != "kron" || len(parts[1]) != 32 {
		return "", false
	}
	if _, err := hex.DecodeString(parts[1]); err != nil {
		return "", false
	}
	return strings.ToLower(parts[1]), true
}

// KronEnvelope: the ingest subject and envelope of one meter message (pure). The event id hashes the payload: the meter
// repeats a message the broker didn't take (up to 2 times), and JetStream's duplicate window keeps one.
func KronEnvelope(org, device string, data []byte, now time.Time) (string, proto.IngestEnvelope) {
	h := sha256.Sum256(data)
	return "ingest." + org + "." + device, proto.IngestEnvelope{
		EventID: device + "-" + hex.EncodeToString(h[:])[:16], Org: org, Device: device,
		Provider: "custom", DeviceModel: kronModel, Raw: data, Timestamp: now.UTC(),
	}
}

// KronSensorTypes: the sensor types a message carries -- none for anything but a readings message (pure).
func KronSensorTypes(device string, data []byte) []string {
	recs, _ := registry.ParseCustom(kronModel, "", string(data), device)
	var out []string
	for _, r := range recs {
		if !slices.Contains(out, r.SensorType) {
			out = append(out, r.SensorType)
		}
	}
	return out
}

func (b *KronBridge) Run(ctx context.Context) {
	go b.prune(ctx)
	for ctx.Err() == nil {
		cons, err := b.JS.Consumer(ctx, "KRON", "kron")
		if err != nil {
			log.Printf("[kron] consumer KRON/kron not available (%v); retrying in 30 s", err)
			select {
			case <-ctx.Done():
				return
			case <-time.After(30 * time.Second):
			}
			continue
		}
		iter, err := cons.Messages()
		if err != nil {
			log.Printf("[kron] messages: %v", err)
			time.Sleep(5 * time.Second)
			continue
		}
		log.Printf("[kron] reading KRON/kron (KS-3000 Wi-Fi meters over NATS MQTT)")
		go func() { <-ctx.Done(); iter.Stop() }()
		for {
			msg, err := iter.Next()
			if err != nil {
				break
			}
			b.handle(ctx, msg)
		}
	}
}

func (b *KronBridge) handle(ctx context.Context, msg jetstream.Msg) {
	device, ok := KronSubject(msg.Subject())
	if !ok {
		_ = msg.Term()
		return
	}
	switch b.Process(ctx, "", device, msg.Data(), b.publishNATS) {
	case Processed, NotAMeter:
		if err := msg.Ack(); err != nil {
			log.Printf("[kron] ack: %v", err)
		}
	case Dropped:
		_ = msg.Term()
	case Retry:
		_ = msg.NakWithDelay(10 * time.Second)
	}
}

// Outcome of one meter message.
type Outcome int

const (
	Processed Outcome = iota // forwarded (and, after a readings message, its next command sent)
	NotAMeter                // not an enabled KS-3000 Wi-Fi of this organization: ignored
	Dropped                  // not a device at all
	Retry                    // Postgres or JetStream failed: try again
)

// Send publishes one command on the meter's command topic -- NATS (a meter on zc8's MQTT listener) or the
// organization's own broker (BrokerBridge, D112).
type Send func(topic, payload string) error

func (b *KronBridge) publishNATS(topic, payload string) error {
	if err := b.NC.Publish(strings.ReplaceAll(topic, "/", "."), []byte(payload)); err != nil {
		return err
	}
	return b.NC.FlushTimeout(5 * time.Second)
}

// Process: one KS-3000 Wi-Fi message, wherever it came from. org (32 hex) limits the device to that organization (a
// broker of one org can't speak for another's devices); "" = any (nats-auth already bound the meter to its own topic).
// send nil = forward only, leave its commands queued.
func (b *KronBridge) Process(ctx context.Context, org, device string, data []byte, send Send) Outcome {
	qctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	var orgHex, orgID, model string
	var allow bool
	err := b.Pool.QueryRow(qctx, `select replace(organization_id::text, '-', ''), organization_id::text, device_model, allow from public.devices where id = $1::uuid`, device).Scan(&orgHex, &orgID, &model, &allow)
	if errors.Is(err, pgx.ErrNoRows) {
		return Dropped
	}
	if err != nil {
		log.Printf("[kron] device lookup: %v", err)
		return Retry
	}
	if model != kronModel || !allow || (org != "" && org != orgHex) {
		return NotAMeter
	}
	subject, env := KronEnvelope(orgHex, device, data, time.Now())
	body, _ := json.Marshal(env)
	if _, err := b.JS.Publish(qctx, subject, body, jetstream.WithMsgID(env.EventID)); err != nil {
		log.Printf("[kron] ingest %s: %v", env.EventID, err)
		return Retry
	}
	types := KronSensorTypes(device, data)
	if len(types) == 0 {
		return Processed // a log or a command answer: no readings, and the meter is still mid-sequence
	}
	if _, err := b.Pool.Exec(qctx, `insert into lns.meter_uplinks (organization_id, registry_device_id, sensor_types) values ($1::uuid, $2::uuid, $3)`, orgID, device, types); err != nil {
		log.Printf("[kron] record uplink: %v", err)
	}
	if send != nil {
		b.sendQueued(qctx, device, send)
	}
	return Processed
}

// sendQueued publishes the device's oldest queued command, marked sent first (one bridge replica may send it).
func (b *KronBridge) sendQueued(ctx context.Context, device string, send Send) {
	var id, topic, payload string
	err := b.Pool.QueryRow(ctx, `
		update lns.meter_commands set status = 'sent', sent_at = now(), updated_at = now()
		where id = (select id from lns.meter_commands where registry_device_id = $1::uuid and status = 'queued' order by created_at limit 1 for update skip locked)
		returning id::text, topic, payload`, device).Scan(&id, &topic, &payload)
	if errors.Is(err, pgx.ErrNoRows) {
		return
	}
	if err != nil {
		log.Printf("[kron] next command: %v", err)
		return
	}
	fail := func(why string) {
		log.Printf("[kron] command %s: %s", id, why)
		_, _ = b.Pool.Exec(ctx, `update lns.meter_commands set status = 'failed', error = $2, updated_at = now() where id = $1::uuid`, id, why)
	}
	if !commandTopic.MatchString(topic) {
		fail("not a KS-3000 command topic: " + topic)
		return
	}
	if err := send(topic, payload); err != nil {
		fail(err.Error())
	}
}

// prune: the verification log only needs recent messages.
func (b *KronBridge) prune(ctx context.Context) {
	t := time.NewTicker(time.Hour)
	defer t.Stop()
	for {
		if _, err := b.Pool.Exec(ctx, `delete from lns.meter_uplinks where received_at < now() - interval '7 days'`); err != nil && ctx.Err() == nil {
			log.Printf("[kron] prune: %v", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}
