import type { CvVehicleClass } from './types.ts';

/**
 * Extended vehicle categories prepared for future Indian-traffic-trained ONNX models.
 * IMPORTANT: The default pretrained COCO-80 YOLOv8n model does NOT have native
 * auto_rickshaw or e_rickshaw classes.
 */
export type ExtendedVehicleClass = CvVehicleClass | 'auto_rickshaw' | 'e_rickshaw';

export interface ModelClassProfile {
  id: 'coco80_yolov8n' | 'bhopal_5class' | 'indian_traffic_custom';
  name: string;
  description: string;
  /** Maps ONNX output class index -> normalized road-vehicle label. Excludes person/face classes. */
  classIdMap: Record<number, ExtendedVehicleClass>;
  /** Minimum total classes required in the ONNX output tensor (`[1, 4 + C, N]`). */
  minOutputClasses: number;
  supportsAutoRickshaw: boolean;
  requiresCustomWeightsUpload: boolean;
  privacyNote: string;
  limitations: string[];
}

export const MODEL_CLASS_PROFILES: Record<ModelClassProfile['id'], ModelClassProfile> = {
  coco80_yolov8n: {
    id: 'coco80_yolov8n',
    name: 'YOLOv8n COCO-80 (Standard)',
    description:
      'Default pretrained COCO-80 vehicle detector mapping bicycle, car, motorcycle, bus, and truck.',
    classIdMap: {
      1: 'bicycle',
      2: 'car',
      3: 'motorcycle',
      5: 'bus',
      7: 'truck',
    },
    minOutputClasses: 8,
    supportsAutoRickshaw: false,
    requiresCustomWeightsUpload: false,
    privacyNote: 'Road vehicles only — class 0 (person) and non-vehicle classes are ignored.',
    limitations: [
      'Auto-rickshaws and e-rickshaws are NOT native COCO-80 classes and may misclassify as car or motorcycle.',
      'Monocular detection accuracy drops under heavy rain, night glare, motion blur, or severe occlusion.',
      'Does not include verified crash detection or license-plate OCR.',
    ],
  },
  bhopal_5class: {
    id: 'bhopal_5class',
    name: 'UrbanFlow Bhopal YOLOv8n (5-Class)',
    description:
      'Fine-tuned YOLOv8n on Bhopal traffic frames (bicycle, bus, car, motorcycle, truck). Auto-rickshaws are grouped under car.',
    classIdMap: {
      0: 'bicycle',
      1: 'bus',
      2: 'car',
      3: 'motorcycle',
      4: 'truck',
    },
    minOutputClasses: 5,
    supportsAutoRickshaw: false,
    requiresCustomWeightsUpload: true,
    privacyNote: 'Road vehicles only — no person, face, or ANPR classes trained.',
    limitations: [
      'Auto-rickshaws are grouped under the car class.',
      'Trained on a small initial single-video dataset (90 train / 22 val images); broader Bhopal evaluation is still recommended.',
    ],
  },
  indian_traffic_custom: {
    id: 'indian_traffic_custom',
    name: 'Custom Indian Traffic ONNX Template',
    description:
      'Configurable class mapping for user-supplied ONNX models trained on Indian road classes (car, two-wheeler, bus, truck, bicycle, auto-rickshaw, e-rickshaw).',
    classIdMap: {
      0: 'car',
      1: 'motorcycle',
      2: 'bus',
      3: 'truck',
      4: 'bicycle',
      5: 'auto_rickshaw',
      6: 'e_rickshaw',
    },
    minOutputClasses: 7,
    supportsAutoRickshaw: true,
    requiresCustomWeightsUpload: true,
    privacyNote:
      'Operator must verify uploaded model weights exclude person/face/ANPR classes and match the expected class index order.',
    limitations: [
      'Requires operator-supplied trained .onnx weights — NO Indian traffic weights are bundled with UrbanFlow.',
      'Detection accuracy is unverified until validated on labeled Bhopal roadway footage.',
    ],
  },
};

export const DEFAULT_MODEL_PROFILE_ID: ModelClassProfile['id'] = 'bhopal_5class';
export const DEFAULT_BHOPAL_MODEL_URL = '/models/urbanflow-bhopal-v1.onnx';

export function getModelClassProfile(id?: string): ModelClassProfile {
  if (id === 'bhopal_5class') return MODEL_CLASS_PROFILES.bhopal_5class;
  if (id === 'indian_traffic_custom') return MODEL_CLASS_PROFILES.indian_traffic_custom;
  return MODEL_CLASS_PROFILES.coco80_yolov8n;
}

/**
 * Validates that an uploaded ONNX model class mapping matches the detected output tensor shape.
 */
export function validateModelProfileCompatibility(
  profile: ModelClassProfile,
  outputClassCount: number,
): { compatible: boolean; error?: string } {
  if (outputClassCount < profile.minOutputClasses) {
    return {
      compatible: false,
      error: `Model output exposes ${outputClassCount} classes, but profile "${profile.name}" requires at least ${profile.minOutputClasses}. Select the matching profile or upload a compatible YOLOv8 ONNX export.`,
    };
  }
  return { compatible: true };
}

/**
 * Maps any ExtendedVehicleClass back into the 5 core COCO-compatible vehicle buckets so
 * existing Cloud SQL cv_analysis_sessions and benchmark schemas stay 100% compatible.
 */
export function toCoreVehicleClass(cls: ExtendedVehicleClass): CvVehicleClass {
  if (cls === 'auto_rickshaw' || cls === 'e_rickshaw') return 'car';
  return cls;
}
