export const order = {
  action: (verb: string, name: string, position: number) => `${verb} · ${name}, vị trí ${position}`,
  position: (position: number, count: number) => `Vị trí ${position}/${count}`,
  target: (position: number, count: number) => `Chuyển đến vị trí ${position} trên ${count}.`,
  first: 'Đã ở đầu danh sách.',
  last: 'Đã ở cuối danh sách.',
  immediate: 'Lưu ngay khi đổi',
  manual: 'Cần bấm Lưu'
} as const;
