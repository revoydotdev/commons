# Commons compute node agent

<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- Copyright SL Revoy / Commons contributors -->

A small program that lets your computer lend its AI models (live captions, translation) to your
network's compute pool. It is one Python file, `commons_node_agent.py`, using only the standard library.

Why Python and not Node: the models it fronts (the live-whisper GPU server, the NLLB sidecar) are
Python, so any machine offering them already has Python. There is nothing to `npm install` or build, and
the whole agent is short enough to read before you run it. It needs Python 3.11 or newer (`tomllib`).

## What you are agreeing to

Read this before you start the agent.

**What runs on your machine.** The agent itself, plus whatever local model servers you list in
`config.toml`. It does not install or start models for you. If you list nothing, it offers nothing.

**What it connects to.** Only your pool's address (`pool_url`), over HTTPS, and only outward. It opens no
listening port. Nobody can connect in to it. If you offer live captions, the audio stream path uses an
address you set up yourself (for example a reverse SSH tunnel you start); the agent does not create it.

**What data passes through your machine.**
- Translation jobs: the text to translate comes to your machine from the pool, goes to your local
  model, and the translated text goes back to the pool. The agent does not write it to disk and does not
  log it. Your local model server may keep its own logs, so check it.
- Live captions: speakers' audio from calls reaches your local caption server. The server turns it into
  text and sends the text back. Audio is not saved by this software.
- The pool sees your node id, the models you offer, your allowed hours, whether you are paused, your
  labels, and how long each job ran. It records no audio or text in its usage events.
- The people whose words pass through your machine have not agreed to you, personally, hearing them.
  Your network's rules decide which groups may use the pool and for what; ask your pool admin before
  you enrol, and do not offer a machine you would not be comfortable having that data on.

**Your controls.** They are local, and the pool cannot override them.
- `commons_node_agent.py pause` stops all work within seconds. `resume` undoes it.
- `[schedule] only_between` and `days` limit work to the hours you choose, in your local time.
- While paused or outside your hours the agent does not poll for work, tells the pool you are paused,
  and refuses a job that was already on its way. If you set `on_pause`, it can also run a command such
  as stopping your tunnel.
- The agent only fetches job input from your pool's own host. The pool cannot point it elsewhere.

**How to stop.**
- Now, temporarily: `commons_node_agent.py pause`.
- Permanently: `systemctl --user disable --now commons-node-agent.service`, then delete
  `~/.config/commons-node/` and `~/.local/share/commons-node/`. Tell your pool admin so the node is retired.
- Your local model servers are separate programs; stop them the way you started them.

## Install

1. Get an enrollment credential from your pool admin. Save it as `~/.config/commons-node/credential`
   (`chmod 600`).
2. Copy `config.example.toml` to `~/.config/commons-node/config.toml` and edit it.
3. Install and start the user unit (commands are at the top of `commons-node-agent.service`).
4. Check: `commons_node_agent.py status` prints whether the agent is accepting work and why.

## How it works

1. Register: POST `{pool_url}/node/register` with your node id, offered models, hours and credential. The
   pool returns a lease.
2. Heartbeat every few seconds. If the pool stops hearing from you it marks the node unavailable (it
   keeps the record); the agent re-registers automatically if the pool forgot it.
3. Work: long-poll `{pool_url}/node/poll`. A job names a capability, a model and a payload reference on the
   pool host. The agent fetches it, posts it to the matching local service, and returns the answer.
4. Warm hint: before a call starts the pool may ask a model to load. For stream models the agent sends
   `{"warm": 1}` to the local `warm_url`.

Models of kind `stream` (live captions) are not carried by the agent. It advertises their `endpoint` and
checks `health_url`; the caption router connects to that endpoint directly.

## Tests

`python3 -m unittest` in this directory. They cover the schedule, the pause rules and the job loop with a
fake pool, and need no network.
