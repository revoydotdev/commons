# Runbook: "some participants look degraded on a call" (Talk)

Topology and TURN mode: `docs/infra/nextcloud-talk/README.md`. Janus and signaling run in container `nextcloud-talk-hpb` on prod; TURN is on ${ENCODER_HOST} (`203.0.113.10:3478`). All times below: DB and `docker logs` are **UTC**, Talk shows ET (UTC-5 in winter).

Example shape: a three-participant call in a room listed for screening shows clustered Janus `No packet received on substream 1 ... falling back to 0` and `Didn't receive video (substream #1) for more than 1 second` warnings while host uplink and CPU stay low. That rules out the host; likely cause is the senders' own upload/CPU or loss on the ${ENCODER_HOST} leg. Confirm per call rather than assuming.

## 1. Find the call window

```bash
${COMMONS_HOST} "sudo -u nextcloud psql -d nextcloud -c \"select id,token,name from oc_talk_rooms where name ilike '%<room name>%'\""
${COMMONS_HOST} "sudo -u nextcloud psql -d nextcloud -tc \"select creation_timestamp, left(message,70) from oc_comments where object_type='chat' and object_id='<room id>' and verb='system' and message like '%call_%' and creation_timestamp > '<YYYY-MM-DD>' order by id\""
```

`call_started`/`call_joined`/`call_left`/`call_ended` give the window; `call_ended` carries `users` and `duration` (seconds). Join/leave times show when load changed (a new participant means a new set of forwarded streams).

## 2. Janus/HPB logs for that window

Container logs (json-file driver, persist across restarts of the container but not recreation); use `-t` for timestamps.

```bash
${COMMONS_HOST} "sudo docker logs -t --since <start>Z --until <end>Z nextcloud-talk-hpb 2>&1 | grep -E 'No packet received on substream|Didn.t receive video \(substream' > /tmp/janus-warn.txt; wc -l /tmp/janus-warn.txt"
# per-minute histogram, to see clusters
${COMMONS_HOST} "sudo docker logs -t --since <start>Z --until <end>Z nextcloud-talk-hpb 2>&1 | grep -E 'No packet received on substream|Didn.t receive video \(substream' | cut -c12-16 | sort | uniq -c"
```

Example `<start>Z`: `<YYYY-MM-DDTHH:MM:SSZ>` (UTC). Warnings carry a Janus handle id (`[6645...]`), not a user name; correlate by time with join events. Substream 1 is the higher simulcast layer: "falling back to 0" means the sender stopped delivering it, which points upstream of Janus (sender uplink/CPU or loss before Janus). Signaling logs are in the same container log (`grep -iE 'error|timeout|disconnect'`).

## 3. Rule the host in or out (Prometheus)

```bash
${COMMONS_HOST} "curl -s -G http://127.0.0.1:9099/api/v1/query_range --data-urlencode 'query=rate(node_network_transmit_bytes_total{device=\"enp2s0\"}[5m])*8' --data-urlencode 'start=<start>Z' --data-urlencode 'end=<end>Z' --data-urlencode 'step=5m'"
${COMMONS_HOST} "curl -s -G http://127.0.0.1:9099/api/v1/query_range --data-urlencode 'query=100-avg(rate(node_cpu_seconds_total{mode=\"idle\"}[5m]))*100' --data-urlencode 'start=<start>Z' --data-urlencode 'end=<end>Z' --data-urlencode 'step=5m'"
```

Values are bit/s and percent CPU (4-core N150; recording encodes use the iGPU). Uplink near the 50 Mbit/s line rate or sustained CPU near saturation means the host is the cause; flat low values mean look at the participants and the ${ENCODER_HOST} leg.

## 4. Participant-side check

On the affected person's browser during a degraded moment: open `chrome://webrtc-internals`, find the outbound-rtp (video) entry, and read `qualityLimitationReason`: `cpu` = their machine is the limit; `bandwidth` = their upload (or the network path) is; `none` = look at receive-side loss (`packetsLost`, `jitter`) on the inbound-rtp of the degraded viewer. Ask them to close other apps, use wired Ethernet, and compare with a different network. Bitrate caps are 1 Mbit/s camera, 2 Mbit/s screen, so a 3-person call needs far less than 50 Mbit/s up.

## 5. A/B test: external TURN off

To test whether the ${ENCODER_HOST} leg is responsible, run a short call with the local relay: remove the `EXTERNAL_TURN_SERVER=` line from `/etc/commons-talk/talk.env` on prod, then `./deploy.sh --talk-only` from the repo (outside any live call; it restarts the HPB). Requires the router 3478 forward (README). Run the same participants and compare the warning counts from step 2. Restore by re-adding `EXTERNAL_TURN_SERVER=203.0.113.10:3478` and redeploying. Previous ICE failures occurred when clients used ${ENCODER_HOST} but Janus used the local relay; the two ends must always agree, which the deploy script guarantees.

## Escalation

If the host is clean and the A/B shows ${ENCODER_HOST} is worse, the open decision in the README (move signaling and Janus to ${ENCODER_HOST}) is the structural fix. ${ENCODER_HOST} TURN supervision is undocumented (TODO in README); check it is up before blaming it: `nc -vzu -w5 203.0.113.10 3478` from off-LAN.
