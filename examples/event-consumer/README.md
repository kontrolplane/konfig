# consuming the event stream

konfig has no returner plugin system, deliberately. salt needs one because its
event bus is not something you can point a consumer at; konfig's is. every fleet
fact — an agent going offline, a converge result, a beacon firing, a git sync
failing — is published on nats as `events.<org>.<category>.<name>`, and
jetstream keeps a short history of it. "write a returner, in-tree, in go, and
redeploy the agent" becomes "subscribe".

`main.go` is the subscription, end to end: connect, scope to a tenant, decode,
act, ack, drain. the only part you replace is `handle`. the rest is connection
management you would otherwise have to get right yourself, and the comments say
why each option is there.

## run it against the dev stack

the bus authenticates with a password, so the consumer needs one. `make env`
writes it into `.env` (`make stack.up` runs it for you), and the stack publishes
nats on `localhost:4222`, which is the consumer's default.

`make stack.up` stays in the foreground, so run the consumer from the repo root
in a second terminal:

```sh
make stack.up                    # terminal 1: generates .env on first run

set -a; source .env; set +a      # terminal 2: exports NATS_CONTROLPLANE_PASSWORD
go run ./examples/event-consumer
```

it prints one line per event: timestamp, organisation, `category.name`, agent,
and the event's data in key order.

```
2026-09-15T19:54:16+02:00  00000000-0000-0000-0000-0000000000e1 agent.online   kontrolplane-application-01 
2026-09-15T19:54:19+02:00  00000000-0000-0000-0000-0000000000e1 state.result   kontrolplane-application-01 error= result= status=completed
```

an idle fleet emits little, so make something happen. with the cli signed in
(see the quickstart in the top-level README):

```sh
konfig run --fact role=application command 'uptime'   # job.returned, one per agent
konfig run --fact role=application converge           # job.returned and state.result
```

`role=application` matches `kontrolplane-application-01`; the stack's other
agents are `role=database` and `role=monitoring`.

the flags, all optional:

| flag | what it does |
| ---- | ------------ |
| `-nats` | server url, default `nats://127.0.0.1:4222`; may carry the credential as `nats://user:password@host:4222` (`NATS_URL`) |
| `-user` | the bus user, default `controlplane` (`NATS_USER`) |
| `-password` | the bus password (`NATS_PASSWORD`, falling back to `NATS_CONTROLPLANE_PASSWORD`) |
| `-org` | subscribe to one organisation's events. the seeded dev org is `00000000-0000-0000-0000-0000000000e1` |
| `-subject` | a raw subject, which overrides `-org`, for anything else the grammar can express |
| `-durable` | a jetstream durable name, so a restart resumes where it stopped |

## which credential

**the controlplane user.** of the two users the bus has, it is the only one that
can read the stream.

`packaging/nats/nats.conf` gives the bus two users with subject permissions. it
used to have one shared token and no permissions at all, so any managed host
could read every organisation's fleet activity and publish desired state to any
other host. the split closed that:

| user | may |
| ---- | --- |
| `controlplane` | everything: publish, subscribe, jetstream |
| `agent` | publish to `controlplane`, `artifacts.get`, `agents.enrol`; subscribe to `agent.>` and `_INBOX.>` |

the agent user cannot subscribe to `events.>` **on purpose**, and it cannot
reach jetstream either. nats refuses a subscription asynchronously: a live
`Subscribe` returns no error and the broker refuses afterwards, so a consumer
using the agent credential connects, logs that it is consuming, and then
receives nothing. the error handler in `main.go` turns that into one line of
output instead of a silent afternoon.

`NATS_TOKEN` is gone. the broker refuses a token at connect with `Authorization
Violation`, which explains nothing, so the example prints a note when
`NATS_TOKEN` is set and no password is.

## the subject is the filter

narrowing the subject is how a consumer takes one organisation, one category, or
one event without decoding and discarding the rest:

```
events.>                        every event, every organisation
events.<org-uuid>.>             one organisation            (-org)
events.none.>                   events with no organisation (auth off)
events.*.beacon.>               every beacon firing
events.*.state.result           every converge result
events.*.inventory.collected    a host's package inventory landing
events.*.config.sync_failed     the one an on-call channel wants
```

the categories and their events are the closed set in `pkg/events/catalogue.go`,
which is also what `konfig validate` checks a reactor pattern against. the
payload is `types.Event` in `pkg/types/event.go`: `id`, `org_id`, `category`,
`name`, `agent_id`, a free-form `data` map, and `timestamp`. with auth off the
subject's org token is `none` but the payload has no `org_id`, so the consumer
prints `-` in that column.

**on a multi-tenant deployment, `events.>` is a subscription to other people's
fleets.** pass `-org`. filtering after decoding makes the broker deliver what it
could have skipped, and, worse, it means the consumer has to hold a credential
that can read every organisation.

## durable or live

without `-durable` the subscription is live-only: anything emitted while the
process was down is gone. with it, jetstream remembers how far the consumer got
and redelivers from there. on the first run it starts at the beginning of the
stream rather than at "new": a durable consumer that starts at "new" skips the
whole backlog without saying so, which looks like "nothing is happening" rather
than a cold start.

`-durable` needs the `EVENTS` stream, which the controlplane creates at startup
when its nats has jetstream (the compose stack runs nats with `-js`). the
consumer never creates it, and exits with an explanation when it is missing.

two properties of that stream matter before anything depends on it:

- **it is bounded and in memory**: 10,000 messages or 24 hours, whichever comes
  first (`pkg/messagebus`). it lives in the nats server, so a nats restart
  empties it and drops the durable's position with it. a durable consumer that
  was down longer than the retention has missed events and cannot tell.
- **events are dropped, not queued, when the publisher is behind.**
  backpressure on a notification stream must never become backpressure on the
  fleet's ingest, so the controlplane drops the event and logs it. the same
  holds at this end: a handler that cannot keep up hits nats' slow-consumer
  path and loses messages, which is why the error handler reports it.

both are the right trade for a notification stream and the wrong one for a
ledger. if what you are building must not miss anything, postgres is the
durable record (task and job history for results, `audit_log` for who did
what), and this stream is how you find out quickly.

## what a real consumer does differently

- **uses its own credential, not the controlplane's.** the controlplane user is
  the bus superuser; handing it to a sink lets that sink publish desired state
  to every host. add a third user to `packaging/nats/nats.conf` that can only
  read one organisation's events:

  ```
  CONSUMER = {
    publish: {
      allow: [
        "$JS.API.STREAM.NAMES",   # the subject -> stream lookup js.Subscribe does
        "$JS.API.CONSUMER.>",     # creating and resuming the durable
        "$JS.ACK.>"               # the acks; drop all three if you run live-only
      ]
    }
    subscribe: { allow: ["events.<org-uuid>.>", "_INBOX.>"] }
  }
  ```

  and give it an entry in `users` beside the other two, e.g.
  `{ user: consumer, password: $NATS_CONSUMER_PASSWORD, permissions: $CONSUMER }`,
  with that variable passed to the `messagebus` service in `compose.yaml`. run
  the example as that user with `-user consumer -org <org-uuid>`.

  the subject permission then enforces the tenancy that `-org` only expresses:
  that user reads its own organisation, live or durably, and `events.>` is
  refused. `_INBOX.>` is there because a push consumer is delivered to an inbox.
  it is the same fleet-wide inbox permission the agent user has; scoping inboxes
  per client needs nats auth callout, the open item at the top of `nats.conf`.

- **treats delivery as at-least-once.** a durable consumer redelivers anything
  un-acked when it stopped, so the same event arrives twice after a crash or an
  ack-wait timeout. `id` is a uuid per event; use it as the idempotency key on
  whatever you write.

- **acks after the work, and keeps the work short.** `handle` acks in a `defer`,
  so a crash mid-write redelivers the event instead of losing it; that is why
  `ManualAck` is set. it only holds if the work is done before the function
  returns, and a handler doing seconds of work per event will also become a slow
  consumer. put anything slow behind a queue the handler writes to.

- **separates the handler from the transport.** here they share one file because
  the file is the documentation. in yours, `handle` should call something with
  its own tests that never sees a `*nats.Msg`.

- **is supervised.** reconnects are unlimited with jitter, but when the
  connection closes for good (say the server rejects the credential twice) the
  example exits non-zero so something restarts it. do not run it under a
  supervisor that treats exit as success.

this example does none of that on purpose. it prints to stdout, dedupes nothing,
retries nothing, and has no dead-letter path. it is the connection handling,
done correctly, with an obvious hole labelled `handle`.
