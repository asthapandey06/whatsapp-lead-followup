# Recording the 90-second demo video

Goal: one short screen recording you can send to brokerage owners. They are not technical, so the video sells the **outcome** ("no lead waits, and you know when one does"), not the code.

## 1. Before you record (5 minutes)

1. Start **Docker Desktop** and wait for **Engine running**.
2. Open a terminal in the project folder (Windows Terminal, PowerShell, or the VS Code terminal):
   ```powershell
   cd D:\Astha\projects\freelance\whatsapp-lead-followup-demo
   npm run db:up
   ```
3. Do one practice run so everything is warmed up:
   ```powershell
   npm run -s demo
   ```
   (`-s` hides npm's own header lines.)
4. Make the text big and the window clean:
   - Maximise the terminal window and zoom in with **Ctrl +** until about 25–30 lines fit on screen.
   - Turn off notifications: Windows Settings → System → **Focus assist** → Alarms only.
   - Close other windows; hide anything personal in the taskbar.
5. Type `cls` to clear the screen. Leave `npm run -s demo` typed but **not** run yet, ready to press Enter.

## Easiest of all: let the computer make the video

```powershell
npm run -s demo:video
```

This records the demo in a browser view designed for prospects (lead board with live clocks, three WhatsApp phones, a city skyline with a pin per enquiry), adds your voice clips from `voiceover/` at exactly the right moments, evens out their volume, and saves a finished **1080p MP4** to `video/demo.mp4` (about 2.5 minutes, ~35–40 MB). It uses Playwright with the Microsoft Edge already on the PC and Windows' built-in video encoder; nothing else to install. Docker must be running (`npm run db:up`).

The page itself is `src/demo/viewer/index.html`; open the Figma file "Lead follow-up demo video frames" in your Figma drafts to see or tweak the key frames.

## Or: let the demo play your voiceover while you screen-record

1. Record the 10 short sentences in [voiceover/SCRIPT.md](voiceover/SCRIPT.md) (phone or laptop) and save them in the `voiceover` folder with the names listed there (e.g. `intro.m4a`).
2. Run:
   ```powershell
   npm run -s demo:narrated
   ```

The demo plays each of your clips at the right moment and waits for it to finish before the next step, so your voice and the screen stay in sync. Daniel's escalation timer is worked out from the length of your clips, so it always fires just after you say "nobody called Daniel". Expect about **90–110 seconds** depending on how fast you speak. Record the screen **with system audio** (see below) and the video is finished, with no editing.

- Sentences you haven't recorded yet are read by Windows' built-in (robotic) voice, so you can test with a few clips first.
- To change the words, re-record the clip. To keep the text in sync for the fallback voice, also edit `VOICEOVER` near the top of `src/demo/runDemo.ts`.

Audio settings for recording:
- **Xbox Game Bar**: Windows Settings → Gaming → Captures → **Audio to record: All**. Otherwise it may record only the terminal's own sound and miss the voice.
- **OBS**: "Desktop Audio" is captured by default.

## 2. Record

Pick one recorder:

- **Xbox Game Bar** (built into Windows): click the terminal, press **Win + Alt + R** to start, and **Win + Alt + R** again to stop. Videos land in `Videos\Captures`. It records just that window, which is ideal.
- **OBS Studio** (free, more control) if you want to record your voice and the screen together with better audio.

Recording the voice: either talk while recording (use a headset mic) or record silently and add the voiceover afterwards in **Clipchamp** (built into Windows 11; free download on Windows 10). Recording the voice separately is easier because the timing doesn't have to be perfect.

## 3. Narration script (about 90 seconds)

The demo itself runs about 40 seconds. The pause while it waits for the escalation timer is your time to talk.

| When | On screen | Say |
|---|---|---|
| Before pressing Enter (0:00–0:12) | Empty terminal | "Most enquiries go cold because nobody replies in the first few minutes. Here's a simple setup I build for brokerages: every lead gets an instant WhatsApp reply, the right agent is alerted, and the manager knows if nobody calls." |
| Press Enter, Sara's lead (0:12–0:20) | `LEAD`, `ASSIGN`, two `WHATSAPP` lines | "A buyer fills in the website form. Within a second she gets a WhatsApp reply, and Lena, who covers Downtown, gets an alert with a one-tap 'mark as contacted' link." |
| Daniel's portal email (0:20–0:28) | `LEAD via NestPortal`, `RETRY`, `WHATSAPP` | "Portal leads work too. The enquiry email is read automatically. And if WhatsApp has a hiccup, it retries by itself." |
| Yusuf, no consent (0:28–0:34) | `consent: no`, `acknowledgement NOT sent` | "This person didn't agree to WhatsApp, so he gets no message. Only the agent is told to call. Consent is respected automatically." |
| Duplicate (0:34–0:38) | `DUPLICATE` | "If someone enquires twice, they're merged: no double messages, no two agents chasing one buyer." |
| Agents tap the link (0:38–0:44) | Two `CONTACTED` lines | "Lena and Karan tap 'contacted' from their phones. Done." |
| Waiting for escalation (0:44–1:02) | "waiting for the 30s escalation timer" | "But nobody called Daniel. In real use the timer is 15 minutes, only during office hours. I've shortened it to 30 seconds for this video…" |
| Escalation (1:02–1:08) | `ESCALATE`, manager `WHATSAPP` | "…and the manager gets a WhatsApp: Daniel hasn't been contacted, he's with Omar. No lead falls through the cracks." |
| Summary (1:08–1:25) | Daily summary block | "Every evening the manager gets a summary: new leads, how fast the team responded, who was escalated. Everything is also logged to a spreadsheet." |
| End (1:25–1:30) | Summary still on screen | "Setup takes about a week, including a 14-day pilot. If you'd like to see it on your own leads, just reply to this email." |

Adjust the last line to match your offer and pricing.

## 4. Edit (optional, 10 minutes in Clipchamp)

- Trim dead time at the start and end.
- Add 3–4 short captions over the key moments: **"Instant WhatsApp reply"**, **"Respects consent"**, **"Manager alerted after 15 min"**, **"Daily summary"**. Many people watch without sound.
- Export at **1080p**. Keep it under 90 seconds and under ~25 MB, so it can go in an email or be shared as a Google Drive / Loom link.

## 5. Checklist before sending

- [ ] Only invented data on screen (it is: `*.example` emails, `+97150000…` numbers, a fictional brokerage).
- [ ] The video says WhatsApp is **simulated** in the demo if anyone asks. Don't claim it's a live client.
- [ ] Nothing from any previous employer is visible (other tabs, folders, taskbar).
