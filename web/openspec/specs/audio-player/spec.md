# Audio Player

## Purpose

Audio clips in bundles are stored as FSB5 banks. This spec fixes what the user hears, which codecs
are supported, and how unsupported codecs are reported.

## Requirements

### Requirement: Supported clips SHALL be playable

Clips the core decodes (PCM16 and IMA ADPCM) SHALL play in the browser through standard means (WAV),
with a loop toggle and a caption naming the sample rate, channel count and codec.

#### Scenario: A PCM clip

- **WHEN** the user opens a PCM16 clip
- **THEN** a player is available with play and loop controls, and the caption shows the rate and
  channels

#### Scenario: Looping

- **WHEN** looping is enabled
- **THEN** the clip repeats without a gap until looping is turned off or the view is left

### Requirement: Unsupported codecs SHALL be reported honestly

Formats the core cannot decode (Vorbis, MP3 and other FMOD codecs) MUST NOT play silently: the viewer
SHALL show the codec and the reason, while the other clip data (rate, channels, duration) stays
available.

#### Scenario: A Vorbis clip

- **WHEN** a Vorbis clip is opened
- **THEN** a "codec not supported" message with the codec name is shown and the player controls are
  disabled

### Requirement: Playback SHALL stop when the view is left

Switching to another asset or returning to the catalog SHALL stop playback and release the decoded
samples.

#### Scenario: Back to the catalog

- **WHEN** the user returns to the catalog during playback
- **THEN** sound stops and the sample buffers are released
