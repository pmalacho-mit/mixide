// Spike 4: print libkeyfinder's key for raw 32-bit float stereo PCM read from stdin.
//
//   ffmpeg -v error -i song.wav -f f32le -ac 2 -ar 44100 - | keyfinder_cli 44100
//
// Prints one line: the key in MixIDE's notation ("A#m", "C"), or "silence".
#include <keyfinder/keyfinder.h>
#include <cstdio>
#include <cstdlib>
#include <vector>

static const char* NAMES[] = {
  "A", "Am", "A#", "A#m", "B", "Bm", "C", "Cm", "C#", "C#m", "D", "Dm",
  "D#", "D#m", "E", "Em", "F", "Fm", "F#", "F#m", "G", "Gm", "G#", "G#m",
};

int main(int argc, char** argv) {
  if (argc < 2) { std::fprintf(stderr, "usage: keyfinder_cli <sample rate> < f32le stereo\n"); return 2; }
  const unsigned rate = std::atoi(argv[1]);
  std::vector<float> samples;
  float buf[8192];
  size_t n;
  while ((n = std::fread(buf, sizeof(float), 8192, stdin)) > 0) samples.insert(samples.end(), buf, buf + n);
  if (samples.empty()) { std::fprintf(stderr, "keyfinder_cli: no audio on stdin\n"); return 1; }

  KeyFinder::AudioData audio;
  audio.setFrameRate(rate);
  audio.setChannels(2);
  audio.addToSampleCount(samples.size());
  for (size_t i = 0; i < samples.size(); i++) audio.setSample(i, samples[i]);

  KeyFinder::KeyFinder finder;
  KeyFinder::key_t key = finder.keyOfAudio(audio);
  if (key == KeyFinder::SILENCE) { std::puts("silence"); return 0; }
  std::puts(NAMES[key]);
  return 0;
}
