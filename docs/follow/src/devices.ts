// Screens a follower might use, in CSS pixels.

import type { Size } from './geometry.ts';

export interface Device extends Size {
  id: string;
  label: string;
}

export const DEVICES: readonly Device[] = [
  { id: 'call', label: 'Laptop sharing a call, 16:9', w: 1280, h: 720 },
  { id: 'laptop', label: 'Laptop, 16:10', w: 1440, h: 900 },
  { id: 'phone', label: 'Phone, portrait', w: 390, h: 844 },
  { id: 'phone-landscape', label: 'Phone, landscape', w: 844, h: 390 },
  { id: 'tablet-portrait', label: 'Tablet, portrait', w: 800, h: 1280 },
];

export const device = (id: string): Device => DEVICES.find(d => d.id === id) ?? DEVICES[0];
