export interface DefaultCategory {
  id: string;
  name: string;
}

// available to every artist; artists can add their own
export const DEFAULT_CATEGORIES: DefaultCategory[] = [
  { id: 'pmu-pigments', name: 'PMU Pigments' },
  { id: 'neuromodulators', name: 'Neuromodulators' },
  { id: 'dermal-fillers', name: 'Dermal Fillers' },
  { id: 'topical-anesthetics', name: 'Topical Anesthetics' },
  { id: 'injectable-medications', name: 'Injectable Medications' },
  { id: 'skincare', name: 'Skincare Products' },
  { id: 'serums', name: 'Serums' },
  { id: 'microneedling', name: 'Microneedling Products' },
  { id: 'medical-supplies', name: 'Medical Supplies' },
  { id: 'needles-cartridges', name: 'Needles and Cartridges' },
  { id: 'other', name: 'Other' },
];

export const UNITS = [
  'units',
  'ml',
  'mg',
  'g',
  'vials',
  'bottles',
  'syringes',
  'tubes',
  'boxes',
  'pieces',
  'cartridges',
  'packs',
];
