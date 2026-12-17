---
"loopzero-sdk-tools": minor
---

`loopzero-sdk-tools/voice` gets speech with the time of each word, and a cache so the same line is paid for once.

- `createElevenLabsTimedSpeechSynthesizer` calls ElevenLabs' `with-timestamps` endpoint and returns the audio with `words` (`word`, `startSeconds`, `endSeconds`) and `durationSeconds`. An answer without an alignment rejects with `VoiceProviderFailure` code `invalid_response`, reason `no_alignment`. `wordsFromCharacterAlignment` does the same conversion on an alignment you already have.
- `createCachedSpeech` speaks a batch of lines through a `SpeechCacheStore`. It reserves the price of the lines the cache lacks in one `spend.reserve` call, speaks nothing when that returns `null` (`status: "over_cap"`), gives the reservation back when the first line fails and keeps it once a line was paid for.
- `createMemorySpeechCache` and `createFileSpeechCache` are the two stores. The file store writes each file under a temporary name and renames it. `speechCacheKey` hashes the parts a cached clip depends on.

`loopzero-sdk-tools/media-generation` gets `createElevenLabsMusicGenerator`, a `MusicGenerator` over ElevenLabs' `/v1/music`. `instrumental` becomes `force_instrumental` and `durationSeconds` becomes `music_length_ms`. A length outside 3 to 600 seconds, lyrics with `instrumental`, or a format other than mp3 is refused before any call.
