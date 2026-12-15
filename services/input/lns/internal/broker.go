package internal

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"log"
	"strings"
	"sync"
	"time"

	MQTT "github.com/eclipse/paho.mqtt.golang"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// BrokerBridge (DECISIONS.md D112): an organization's own MQTT broker as an input. Devices that already publish there --
// a Kron KS-3000 Wi-Fi on device/{device id}/telemetry -- reach zc8 without being reconfigured. For every enabled
// lns.mqtt_brokers row it keeps one MQTT connection subscribed to the row's topic; the "+" level of the topic is the
// zc8 device id. A message of an enabled KS-3000 Wi-Fi of the broker's organization takes KronBridge.Process -- the
// same path as a meter on NATS's MQTT listener (ingest, verification log) -- and, with relay_commands on, the meter's
// next queued command goes back out on this broker (ks-01/{serial}/reply). Anything else on the topic is ignored
// (LoRaWAN devices arrive through their network server).
type BrokerBridge struct {
	Kron     *KronBridge
	Pool     *pgxpool.Pool
	Open     func(stored string) (string, error) // decrypts what apps/api encrypted (SECRETS_KEY)
	Instance string
	Group    string // MQTT shared-subscription group when several replicas run

	mu    sync.Mutex
	conns map[string]*brokerConn
}

type Broker struct {
	ID, OrgHex, Name, URL, Username, PasswordEnc, Topic string
	Relay                                               bool
}

func (b Broker) fingerprint() string {
	h := sha256.Sum256([]byte(strings.Join([]string{b.URL, b.Username, b.PasswordEnc, b.Topic, fmt.Sprint(b.Relay)}, "|")))
	return hex.EncodeToString(h[:8])
}

type brokerConn struct {
	broker Broker
	fp     string
	client MQTT.Client
	seen   time.Time // last_message_at written (at most once a minute)
}

// TopicDevice: the device id a topic names at the pattern's "+" level, as 32 lowercase hex (pure; broker_test.go).
func TopicDevice(pattern, topic string) (string, bool) {
	p, t := strings.Split(pattern, "/"), strings.Split(topic, "/")
	if len(p) != len(t) {
		return "", false
	}
	id := ""
	for i := range p {
		switch {
		case p[i] == "+":
			id = t[i]
		case p[i] != t[i]:
			return "", false
		}
	}
	id = strings.ToLower(strings.ReplaceAll(id, "-", ""))
	if len(id) != 32 {
		return "", false
	}
	if _, err := hex.DecodeString(id); err != nil {
		return "", false
	}
	return id, true
}

func (bb *BrokerBridge) Run(ctx context.Context, refresh time.Duration) {
	bb.conns = map[string]*brokerConn{}
	t := time.NewTicker(refresh)
	defer t.Stop()
	for {
		bb.reconcile(ctx)
		select {
		case <-ctx.Done():
			bb.mu.Lock()
			for _, c := range bb.conns {
				c.client.Disconnect(250)
			}
			bb.mu.Unlock()
			return
		case <-t.C:
		}
	}
}

func (bb *BrokerBridge) load(ctx context.Context) ([]Broker, error) {
	rows, err := bb.Pool.Query(ctx, `select id::text, replace(organization_id::text, '-', ''), name, url, coalesce(username, ''), coalesce(password_enc, ''), topic, relay_commands
		from lns.mqtt_brokers where enabled order by id`)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (Broker, error) {
		var b Broker
		err := r.Scan(&b.ID, &b.OrgHex, &b.Name, &b.URL, &b.Username, &b.PasswordEnc, &b.Topic, &b.Relay)
		return b, err
	})
}

func (bb *BrokerBridge) reconcile(ctx context.Context) {
	qctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	brokers, err := bb.load(qctx)
	if err != nil {
		log.Printf("[broker] load: %v", err)
		return
	}
	bb.mu.Lock()
	defer bb.mu.Unlock()
	want := map[string]bool{}
	for _, b := range brokers {
		want[b.ID] = true
		if c, ok := bb.conns[b.ID]; ok {
			if c.fp == b.fingerprint() {
				continue
			}
			log.Printf("[broker] %s: settings changed, reconnecting", b.Name)
			c.client.Disconnect(250)
			delete(bb.conns, b.ID)
		}
		pw := ""
		if b.PasswordEnc != "" {
			if pw, err = bb.Open(b.PasswordEnc); err != nil {
				log.Printf("[broker] %s: can't decrypt the password (SECRETS_KEY mismatch?): %v", b.Name, err)
				bb.status(b.ID, "can't decrypt the password", false)
				continue
			}
		}
		bb.conns[b.ID] = bb.connect(ctx, b, pw)
	}
	for id, c := range bb.conns {
		if !want[id] {
			log.Printf("[broker] %s: removed or disabled, disconnecting", c.broker.Name)
			c.client.Disconnect(250)
			delete(bb.conns, id)
		}
	}
}

func (bb *BrokerBridge) connect(ctx context.Context, b Broker, password string) *brokerConn {
	c := &brokerConn{broker: b, fp: b.fingerprint()}
	topic := b.Topic
	if bb.Group != "" {
		topic = "$share/" + bb.Group + "/" + topic
	}
	opts := MQTT.NewClientOptions().
		AddBroker(b.URL).
		SetClientID(fmt.Sprintf("zc8-bridge-%s-%s", b.ID[len(b.ID)-8:], bb.Instance)).
		SetUsername(b.Username).
		SetPassword(password).
		SetCleanSession(true).
		SetAutoReconnect(true).
		SetConnectRetry(true).
		SetConnectRetryInterval(10 * time.Second).
		SetOrderMatters(false)
	opts.SetOnConnectHandler(func(cl MQTT.Client) {
		if tok := cl.Subscribe(topic, 1, func(_ MQTT.Client, m MQTT.Message) { bb.message(ctx, c, m) }); tok.Wait() && tok.Error() != nil {
			log.Printf("[broker] %s: subscribe %s: %v", b.Name, topic, tok.Error())
			bb.status(b.ID, "subscribe: "+tok.Error().Error(), false)
			return
		}
		log.Printf("[broker] %s: subscribed %s (commands relayed: %v)", b.Name, b.Topic, b.Relay)
		bb.status(b.ID, "", true)
	})
	opts.SetConnectionLostHandler(func(_ MQTT.Client, err error) {
		log.Printf("[broker] %s: connection lost: %v", b.Name, err)
		bb.status(b.ID, "connection lost: "+err.Error(), false)
	})
	c.client = MQTT.NewClient(opts)
	c.client.Connect() // retries by itself (SetConnectRetry)
	return c
}

func (bb *BrokerBridge) message(ctx context.Context, c *brokerConn, m MQTT.Message) {
	device, ok := TopicDevice(c.broker.Topic, m.Topic())
	if !ok {
		return
	}
	var send Send
	if c.broker.Relay {
		send = func(topic, payload string) error {
			tok := c.client.Publish(topic, 1, false, payload)
			if !tok.WaitTimeout(10 * time.Second) {
				return fmt.Errorf("publish %s: timeout", topic)
			}
			return tok.Error()
		}
	}
	switch bb.Kron.Process(ctx, c.broker.OrgHex, device, m.Payload(), send) {
	case Processed:
		bb.mu.Lock()
		stale := time.Since(c.seen) > time.Minute
		if stale {
			c.seen = time.Now()
		}
		bb.mu.Unlock()
		if stale {
			qctx, cancel := context.WithTimeout(ctx, 5*time.Second)
			defer cancel()
			_, _ = bb.Pool.Exec(qctx, `update lns.mqtt_brokers set last_message_at = now() where id = $1::uuid`, c.broker.ID)
		}
	case Retry:
		log.Printf("[broker] %s: %s not forwarded (will take the next message)", c.broker.Name, device)
	}
}

func (bb *BrokerBridge) status(id, errText string, connected bool) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	q := `update lns.mqtt_brokers set conn_error = nullif($2, '') where id = $1::uuid`
	if connected {
		q = `update lns.mqtt_brokers set conn_error = null, connected_at = now() where id = $1::uuid`
	}
	var err error
	if connected {
		_, err = bb.Pool.Exec(ctx, q, id)
	} else {
		_, err = bb.Pool.Exec(ctx, q, id, errText)
	}
	if err != nil {
		log.Printf("[broker] status: %v", err)
	}
}
