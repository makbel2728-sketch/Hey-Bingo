export interface AudioSegment {
  start: number;
  end: number;
}

// Exact speech boundaries (in seconds) extracted from Enat_Bingo_bd2233da.mp3
// Numbers 1..75 correspond to Amharic calls: "B አንድ" .. "O ሰባ አምስት"
export const BINGO_AUDIO_SEGMENTS: Record<number, AudioSegment> = {
  1: { start: 0.0, end: 1.11 },
  2: { start: 1.364, end: 2.502 },
  3: { start: 2.74, end: 3.905 },
  4: { start: 4.153, end: 5.293 },
  5: { start: 5.528, end: 6.752 },
  6: { start: 6.993, end: 8.271 },
  7: { start: 8.51, end: 9.686 },
  8: { start: 9.928, end: 11.175 },
  9: { start: 11.42, end: 12.565 },
  10: { start: 12.821, end: 14.007 },
  11: { start: 14.283, end: 15.68 },
  12: { start: 15.938, end: 17.302 },
  13: { start: 17.549, end: 18.937 },
  14: { start: 19.177, end: 20.578 },
  15: { start: 20.811, end: 22.311 },
  16: { start: 22.555, end: 24.083 },
  17: { start: 24.337, end: 25.764 },
  18: { start: 26.01, end: 27.538 },
  19: { start: 27.779, end: 29.21 },
  20: { start: 29.455, end: 30.556 },
  21: { start: 30.858, end: 32.205 },
  22: { start: 32.494, end: 33.913 },
  23: { start: 34.175, end: 35.589 },
  24: { start: 35.847, end: 37.313 },
  25: { start: 37.58, end: 39.118 },
  26: { start: 39.371, end: 40.917 },
  27: { start: 41.18, end: 42.644 },
  28: { start: 42.902, end: 44.454 },
  29: { start: 44.702, end: 46.141 },
  30: { start: 46.414, end: 47.653 },
  31: { start: 47.911, end: 49.466 },
  32: { start: 49.727, end: 51.314 },
  33: { start: 51.57, end: 53.171 },
  34: { start: 53.44, end: 55.072 },
  35: { start: 55.33, end: 57.051 },
  36: { start: 57.3, end: 59.015 },
  37: { start: 59.276, end: 60.924 },
  38: { start: 61.18, end: 62.898 },
  39: { start: 63.143, end: 64.764 },
  40: { start: 65.039, end: 66.105 },
  41: { start: 66.397, end: 67.491 },
  42: { start: 67.773, end: 68.938 },
  43: { start: 69.199, end: 70.371 },
  44: { start: 70.64, end: 71.838 },
  45: { start: 72.095, end: 73.383 },
  46: { start: 73.621, end: 75.2 },
  47: { start: 75.438, end: 76.952 },
  48: { start: 77.178, end: 78.752 },
  49: { start: 78.996, end: 80.498 },
  50: { start: 80.748, end: 81.954 },
  51: { start: 82.207, end: 83.444 },
  52: { start: 83.708, end: 85.01 },
  53: { start: 85.244, end: 86.589 },
  54: { start: 86.827, end: 88.214 },
  55: { start: 88.44, end: 89.92 },
  56: { start: 90.142, end: 91.611 },
  57: { start: 91.838, end: 93.247 },
  58: { start: 93.473, end: 94.93 },
  59: { start: 95.161, end: 96.535 },
  60: { start: 96.774, end: 98.025 },
  61: { start: 98.29, end: 99.708 },
  62: { start: 99.982, end: 101.433 },
  63: { start: 101.686, end: 103.171 },
  64: { start: 103.431, end: 104.947 },
  65: { start: 105.207, end: 106.805 },
  66: { start: 107.053, end: 108.648 },
  67: { start: 108.893, end: 110.404 },
  68: { start: 110.654, end: 112.236 },
  69: { start: 112.484, end: 113.981 },
  70: { start: 114.245, end: 115.325 },
  71: { start: 115.6, end: 116.691 },
  72: { start: 116.961, end: 118.138 },
  73: { start: 118.387, end: 119.591 },
  74: { start: 119.848, end: 121.062 },
  75: { start: 121.315, end: 122.638 },
};

export const BINGO_VOICE_MESSAGES = {
  cardLocked: { start: 122.96, end: 124.32 },
  cardUnregistered: { start: 124.729, end: 126.536 },
  goodBingo: { start: 126.895, end: 127.759 },
} as const;

export function getAudioSegmentForNumber(num: number): AudioSegment | null {
  if (!Number.isInteger(num) || num < 1 || num > 75) {
    return null;
  }
  return BINGO_AUDIO_SEGMENTS[num] ?? null;
}

export function getBingoColumnLetter(num: number): 'B' | 'I' | 'N' | 'G' | 'O' {
  if (num <= 15) return 'B';
  if (num <= 30) return 'I';
  if (num <= 45) return 'N';
  if (num <= 60) return 'G';
  return 'O';
}

export function formatBingoCall(num: number): string {
  return `${getBingoColumnLetter(num)}-${num}`;
}
