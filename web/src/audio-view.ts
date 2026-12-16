// The audio player: a WAV built by the core, a loop switch and a caption naming the codec. Codecs
// the build cannot decode (Vorbis) come back with a reason instead of silence.

import type { Asset, Bridge } from "./bridge";

export interface AudioView {
  dispose(): void;
  summary(): string;
}

function seconds(value: number): string {
  return `${value.toFixed(2)} s`;
}

export async function createAudioView(
  host: HTMLElement,
  bridge: Bridge,
  asset: Asset,
): Promise<AudioView> {
  host.replaceChildren();
  const clip = await bridge.audio(asset, true);

  const card = document.createElement("div");
  card.className = "audio-card";
  const title = document.createElement("div");
  title.className = "audio-title";
  title.textContent = clip.name;
  const caption = document.createElement("div");
  caption.className = "audio-caption";
  caption.textContent = [
    clip.codec,
    `${clip.rate} Hz`,
    `${clip.channels} channel${clip.channels === 1 ? "" : "s"}`,
    seconds(clip.duration),
  ].join(" · ");

  const message = document.createElement("p");
  message.className = "audio-message";

  let url: string | null = null;
  let audio: HTMLAudioElement | null = null;
  let loop = true;

  if (clip.wav) {
    url = URL.createObjectURL(new Blob([new Uint8Array(clip.wav)], { type: "audio/wav" }));
    audio = new Audio(url);
    audio.controls = true;
    audio.loop = loop;
    const loopLabel = document.createElement("label");
    loopLabel.className = "loop";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = loop;
    checkbox.addEventListener("change", () => {
      loop = checkbox.checked;
      if (audio) audio.loop = loop;
    });
    loopLabel.append(checkbox, document.createTextNode("loop"));
    card.append(title, caption, audio, loopLabel);
    message.textContent = "Playback runs in the browser; nothing is downloaded.";
  } else {
    card.append(title, caption);
    message.className = "audio-message error";
    message.textContent = `${clip.codec} is not decoded by this build${
      clip.error ? `: ${clip.error}` : ""
    }`;
    card.append(message);
  }

  host.append(card);

  return {
    dispose() {
      if (audio) {
        audio.pause();
        audio.removeAttribute("src");
        audio.load();
      }
      if (url) URL.revokeObjectURL(url);
      card.remove();
    },
    summary() {
      return `${clip.codec} · ${clip.rate} Hz · ${clip.channels} ch`;
    },
  };
}
