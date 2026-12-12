/**
 * A deliberately sparse Austin base map drawn under/over the region picker: the river and
 * lakes, the six highways people navigate by, and two landmarks. Lines are rough [lng, lat]
 * polylines (~200 m), bundled with the widget so nothing loads from outside the CSP.
 * Points on MoPac, I-35, 290 and 71 reuse the region boundary vertices so roads sit on the
 * zone edges they define.
 */
export type LngLat = [number, number];

export interface BaseLine {
  id: string;
  label?: string;
  /** Where to put the label (a point near the line, inside the map). */
  labelAt?: LngLat;
  points: LngLat[];
}

/** Lake Travis tip, Lake Austin, Lady Bird Lake, then the Colorado River east. */
export const WATER: BaseLine[] = [
  {
    id: "lakes",
    points: [
      [-97.96, 30.412], [-97.935, 30.402], [-97.907, 30.392], [-97.885, 30.386], [-97.865, 30.379],
      [-97.845, 30.369], [-97.825, 30.358], [-97.805, 30.352], [-97.792, 30.35], [-97.788, 30.335],
      [-97.79, 30.318], [-97.785, 30.296], [-97.778, 30.28], [-97.772, 30.268], [-97.758, 30.265],
      [-97.745, 30.261], [-97.734, 30.252], [-97.715, 30.25],
    ],
  },
  {
    id: "river",
    points: [
      [-97.715, 30.25], [-97.69, 30.244], [-97.665, 30.236], [-97.64, 30.222], [-97.61, 30.21],
      [-97.58, 30.198], [-97.53, 30.18],
    ],
  },
];

export const ROADS: BaseLine[] = [
  {
    id: "i35",
    label: "I-35",
    labelAt: [-97.648, 30.47],
    points: [
      [-97.678, 30.55], [-97.672, 30.5], [-97.665, 30.45], [-97.667, 30.413], [-97.693, 30.357],
      [-97.703, 30.322], [-97.716, 30.307], [-97.727, 30.283], [-97.734, 30.25], [-97.745, 30.235],
      [-97.757, 30.218], [-97.785, 30.17], [-97.82, 30.11], [-97.84, 30.06],
    ],
  },
  {
    id: "mopac",
    label: "MoPac",
    labelAt: [-97.7, 30.49],
    points: [
      [-97.7, 30.48], [-97.709, 30.433], [-97.731, 30.384], [-97.748, 30.34], [-97.752, 30.315],
      [-97.757, 30.3], [-97.763, 30.283], [-97.772, 30.268], [-97.785, 30.25], [-97.797, 30.236],
      [-97.83, 30.19], [-97.856, 30.172],
    ],
  },
  {
    id: "us183",
    label: "183",
    labelAt: [-97.815, 30.468],
    points: [
      [-97.86, 30.51], [-97.83, 30.48], [-97.8, 30.45], [-97.748, 30.405], [-97.731, 30.384],
      [-97.693, 30.357], [-97.668, 30.335], [-97.66, 30.3], [-97.67, 30.26], [-97.69, 30.215],
      [-97.685, 30.16], [-97.67, 30.1],
    ],
  },
  {
    id: "us290",
    label: "290",
    labelAt: [-97.6, 30.355],
    points: [
      [-97.703, 30.322], [-97.68, 30.326], [-97.65, 30.331], [-97.62, 30.336], [-97.55, 30.35],
    ],
  },
  {
    id: "us290w",
    label: "290",
    labelAt: [-97.905, 30.218],
    points: [[-97.797, 30.236], [-97.82, 30.234], [-97.86, 30.235], [-97.96, 30.232]],
  },
  {
    id: "sh71",
    label: "71",
    labelAt: [-97.6, 30.188],
    points: [
      [-97.757, 30.218], [-97.73, 30.218], [-97.7, 30.215], [-97.67, 30.212], [-97.63, 30.205],
      [-97.55, 30.195],
    ],
  },
  {
    id: "loop360",
    label: "360",
    labelAt: [-97.818, 30.3],
    points: [
      [-97.797, 30.236], [-97.803, 30.26], [-97.8, 30.29], [-97.785, 30.33], [-97.792, 30.35],
      [-97.775, 30.37], [-97.757, 30.39], [-97.748, 30.405],
    ],
  },
];

export const LANDMARKS: { id: string; label: string; at: LngLat }[] = [
  { id: "airport", label: "Airport", at: [-97.666, 30.197] },
];
