# Voice mode

Talk to a chat and hear it answer. Voice mode is hands-free: you speak, the agent replies out loud, and you can cut in at any
time. Everything said is also written in the chat.

Voice mode is off by default, and only the operator can use it. The speech can run free on the gateway's own machine, which needs
Python 3.10 or newer. [Set up voice mode](voice-setup.md) first.

## Talk to a chat

1. Open a chat, or start a new one.
2. Press **Start voice mode** beside the send button. Allow the microphone if you are asked.
3. Wait for three quick beeps, then speak.
4. Pause when you have finished. After about a second of silence your words are sent.

The line above the message box shows whether the agent is listening, thinking or speaking. While it thinks you hear a soft note,
and while it uses a tool you hear a pair of notes. With Claude and opencode it also reads out the short description of a
tool call that has one, such as a shell command's.

On a new chat, the first thing you say becomes the first message. The agent, engine and model are the ones you picked.

Each spoken message costs the same as a typed one.

## Interrupt

Start talking. The agent stops speaking and listens. It is told how much of its reply you heard.

If you pause in the middle of a thought and carry on before the answer starts, the agent takes both parts together. If you only
coughed, it carries on with its answer.

## Speak while it is busy with a long job

You can talk while the agent is running something long. The job is not stopped.

| Engine | What happens |
|---|---|
| Claude | A command that has run for more than five seconds moves to the background. The agent answers you, and tells you when the job ends |
| opencode 2 | Your words join the running work at its next step |
| Other engines | You hear "Still working on the last thing", and your message is answered next |

On those other engines, speaking stops the reply if nothing long is running.

## Answer a question

When an agent asks you to choose between options, voice mode reads the question out. Say the number or the name of an option, or
say "read the options" to hear them again. It repeats your choice and waits for a **yes** before it sends it.

## Hang up

Say "hang up" or "end the call", or press **End voice mode**. When you ask the agent, it says goodbye first and then the microphone
turns off. The chat stays, and you can go on typing or start voice again later.

## Hold a button to talk instead

In a noisy room, use push-to-talk. Hold the voice button while you speak and let go to send. On a keyboard, hold Space or Enter
with the button selected.

```yaml
voice:
  enabled: true
  mode: push-to-talk
```

## On a phone

| Where | What happens when the screen locks |
|---|---|
| Hundredfold app on Android | Voice carries on. A notification has a **Stop** button |
| Safari on an iPhone or iPad | Voice pauses. When you come back, you hear any reply you missed and it listens again. It may ask for a tap first |
| Browser on Android | Some browsers carry on and some pause, as on an iPhone |

The Android app asks for the microphone and for notifications, and voice mode needs only the microphone. If you refuse
notifications, Android hides the voice notification, so there is no **Stop** button on the lock screen: stop voice mode in the
app, or stop the app from Android's list of active apps.

A phone call pauses voice mode. See [the desktop and phone apps](desktop-and-mobile.md) for how to get the app.

## If the connection drops

You hear a falling pair of notes, and the screen says **Connection lost. Reconnecting…**. Three rising notes mean it is back.
What you were saying at that moment was not sent, so say it again. A reply that finished while you were away is spoken when you
return.

It keeps trying for two minutes, then ends voice mode.

## Limits

- The free local speech understands and speaks English only.
- One message can be up to 60 seconds long. You can raise that to 120.
- A browser gives a page the microphone only over HTTPS, or on the gateway's own machine. See
  [Behind a proxy](behind-a-proxy.md).

## Related

- [Set up voice mode](voice-setup.md)
- [Read messages aloud](read-aloud.md)
- [Chats](chats.md)
- For contributors: [how it works](internals/voice.md)
