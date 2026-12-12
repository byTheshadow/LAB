export const WARDROBE_GENDERS = ['male', 'female', 'unisex', 'none'];

export const WARDROBE_GENDER_LABELS = {
  male: '男性',
  female: '女性',
  unisex: '中性',
  none: '无性别',
};

export const WARDROBE_FILTER_LABELS = {
  all: '全部分类',
  male: '适配男性',
  female: '适配女性',
  unisex: '仅中性',
  none: '仅无性别',
};

export function normalizeWardrobeGender(value) {
  return WARDROBE_GENDERS.includes(value) ? value : 'unisex';
}

export function matchesWardrobeFilter(gender, filter = 'all') {
  if (filter === 'all') return true;
  const value = normalizeWardrobeGender(gender);
  if (filter === 'male' || filter === 'female') return value === filter || value === 'unisex' || value === 'none';
  return value === filter;
}
