# Talk, it clicks

In **Settings → Browser & this computer → Control from Hermes**, enable control
and wait for the driver. Under **Talk, it clicks**:

1. Enter a target application name (for example, Safari).
2. Hold the button, wait for the microphone indicator, speak a short command
   such as “scroll down,” then release. Space or Enter also works while the
   button is focused. You can type the command instead.
3. Review or edit the transcript, then select **Preview**. Preview posts no input.
4. Select **Run** for a supported preview. A different command or application
   needs a new preview. The existing Control from Hermes stop bar remains in
   force. Held actions show a native confirmation with the action, target and
   reason. Cancel is the default. Denied actions cannot run. Pointer clicks are
   refused because a screen point alone does not identify a safe control.
5. For longer requests, paste the transcript into your intended Hermes chat.
   The panel does not send a chat message on its own.

While you hold, Conduit streams the audio to the connected Hermes dashboard's
live speech to text (`/api/audio/transcribe-stream`), as every dictation in
Conduit does, and keeps the clip. When the live words don't come (no live
provider, `stt.streaming` off, a dropped socket), the clip goes to the
dashboard's dictation endpoint on release, as before. Only the final words
fill the editable draft. The dashboard's configured speech provider
determines whether it is processed locally or remotely. The panel does not
keep the recording. The mic
is not used in the background; cancelling, leaving the panel, or reaching the
20-second recording limit drops the hold. This is not a global hotkey, a live
screen broadcast, or automatic execution of partial transcripts.

The hold/release and fast-path workflow draws on [Freefall](https://github.com/walidboulanouar/freefall).
This UI reuses Conduit's recorder and Hermes dictation instead of adding a new
speech provider, permission path, or driver.
