export const PACKAGE_SOURCE = {
  order: 'This order',
  product: 'Product',
  default: 'Company default',
};

export function gramsOfKg(weightKg) {
  const grams = Math.round(Number(weightKg) * 1000);
  return grams > 0 ? grams : 0;
}

export function kgOfGrams(grams) {
  const g = Number(grams);
  if (!(g > 0)) return 0;
  return Math.round(g) / 1000;
}

export function packageWeight(pack) {
  const grams = gramsOfKg(pack?.weightKg);
  return grams > 0 ? `${grams} g` : '—';
}

export function packageSize(pack) {
  if (!pack || !(Number(pack.lengthCm) || Number(pack.breadthCm) || Number(pack.heightCm))) return '—';
  return `${pack.lengthCm || 0} × ${pack.breadthCm || 0} × ${pack.heightCm || 0} cm`;
}

export function packageForm(pack) {
  const value = (num) => (Number(num) > 0 ? String(num) : '');
  const grams = gramsOfKg(pack?.weightKg);
  return {
    weightG: grams > 0 ? String(grams) : '',
    lengthCm: value(pack?.lengthCm),
    breadthCm: value(pack?.breadthCm),
    heightCm: value(pack?.heightCm),
  };
}

export function packagePayload(form) {
  return {
    weightKg: kgOfGrams(form?.weightG),
    lengthCm: form?.lengthCm,
    breadthCm: form?.breadthCm,
    heightCm: form?.heightCm,
  };
}
