/**
 * Camera source abstraction separating implemented local/browser sources
 * from unconfigured future RTSP/IP/municipal CCTV infrastructure.
 */

export type CameraSourceKind =
  | 'uploaded_video'
  | 'browser_webcam'
  | 'rtsp_unconfigured'
  | 'ip_stream_unconfigured'
  | 'simulation_only';

export type CameraConnectionStatus =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'degraded'
  | 'reconnecting'
  | 'disconnected'
  | 'error'
  | 'unconfigured';

export type CameraDisplayBadge =
  | 'SIMULATION'
  | 'UPLOADED VIDEO'
  | 'LIVE CAMERA'
  | 'STALE DATA'
  | 'CAMERA DISCONNECTED';

/**
 * Integration-ready interface for a future server-side RTSP / ONVIF / IP camera adapter.
 * No RTSP server, FFmpeg worker, or municipal camera credentials exist in this deployment.
 */
export type CameraIntegrationCategory =
  | 'local_uploaded_video'
  | 'browser_webcam'
  | 'configured_camera_unconnected'
  | 'connected_live_cctv';

export interface CameraSourceClassification {
  category: CameraIntegrationCategory;
  label: string;
  liveMunicipalFeed: boolean;
  connected: boolean;
  summary: string;
}

export interface FutureLiveCameraAdapter {
  readonly kind: 'rtsp' | 'ip_http_hls' | 'onvif';
  readonly configured: false;
  getStatus(): {
    connected: false;
    status: 'unconfigured';
    reason: string;
    externalRequirements: string[];
  };
}

export interface CameraAdapterReadinessSnapshot {
  supportedSources: {
    uploadedVideo: boolean;
    browserWebcamPermissionBased: boolean;
    rtspCctv: boolean;
    ipHttpHlsOnvif: boolean;
    municipalCctvConnected: boolean;
  };
  rtspAdapter: {
    connected: boolean;
    status: string;
    reason: string;
    externalRequirements: string[];
  };
  activeCameraIntersections: string[];
  fallbackIntersections: string[];
}

export function describeCameraIntegrationCategory(params: {
  sourceKind: CameraSourceKind;
  connectionStatus: CameraConnectionStatus;
}): CameraSourceClassification {
  if (params.sourceKind === 'uploaded_video') {
    return {
      category: 'local_uploaded_video',
      label: 'Local Uploaded Video',
      liveMunicipalFeed: false,
      connected: params.connectionStatus === 'connected',
      summary: 'On-device MP4/WebM/MOV file played locally in the browser. Not a live CCTV feed.',
    };
  }
  if (params.sourceKind === 'browser_webcam') {
    return {
      category: 'browser_webcam',
      label: 'Browser Webcam (Local Permission)',
      liveMunicipalFeed: false,
      connected: params.connectionStatus === 'connected',
      summary:
        params.connectionStatus === 'connected'
          ? 'Local operator webcam active via browser permission. Not municipal CCTV.'
          : 'Browser webcam inactive or disconnected.',
    };
  }
  return {
    category: 'configured_camera_unconnected',
    label:
      params.sourceKind === 'rtsp_unconfigured' || params.sourceKind === 'ip_stream_unconfigured'
        ? 'Configured Source (Not Connected)'
        : 'No Live Camera Connected',
    liveMunicipalFeed: false,
    connected: false,
    summary:
      'No authorized live municipal RTSP/ONVIF CCTV stream is connected in this environment.',
  };
}

export const UNCONFIGURED_RTSP_ADAPTER: FutureLiveCameraAdapter = {
  kind: 'rtsp',
  configured: false,
  getStatus: () => ({
    connected: false,
    status: 'unconfigured',
    reason:
      'Live RTSP/IP municipal CCTV ingestion is NOT connected in this environment. Upload local traffic videos or use optional permission-based browser webcam input.',
    externalRequirements: [
      'Authorized RTSP/ONVIF camera URLs and credentials stored strictly server-side',
      'Server-side FFmpeg/OpenCV frame-grabbing worker with network access to camera VLAN',
      'Dedicated GPU/edge compute node for multi-stream real-time YOLO + ByteTrack inference',
    ],
  }),
};

/**
 * Determines the exact honest UI source badge.
 * Never returns "LIVE CAMERA" for an uploaded video file or simulation!
 */
export function resolveCameraDisplayBadge(params: {
  sourceKind: CameraSourceKind;
  connectionStatus: CameraConnectionStatus;
  telemetryAgeSec: number | null;
  staleThresholdSec?: number;
}): CameraDisplayBadge {
  const staleThreshold = params.staleThresholdSec ?? 15;
  if (
    params.connectionStatus === 'disconnected' ||
    params.connectionStatus === 'error'
  ) {
    return 'CAMERA DISCONNECTED';
  }
  if (params.telemetryAgeSec !== null && params.telemetryAgeSec > staleThreshold) {
    return 'STALE DATA';
  }
  if (params.sourceKind === 'browser_webcam' && params.connectionStatus === 'connected') {
    return 'LIVE CAMERA';
  }
  if (params.sourceKind === 'uploaded_video') {
    return 'UPLOADED VIDEO';
  }
  return 'SIMULATION';
}

/**
 * Requests a permission-based local browser webcam stream ONLY on explicit operator action.
 * Never stores or transmits raw video to any server; returns explicit error if unavailable/denied.
 */
export async function requestBrowserWebcamStream(constraints?: {
  width?: number;
  height?: number;
}): Promise<MediaStream> {
  if (
    typeof navigator === 'undefined' ||
    !navigator.mediaDevices ||
    typeof navigator.mediaDevices.getUserMedia !== 'function'
  ) {
    throw new Error(
      'Browser webcam API (navigator.mediaDevices.getUserMedia) is unavailable in this browser or context.',
    );
  }
  return navigator.mediaDevices.getUserMedia({
    video: {
      width: { ideal: constraints?.width ?? 640 },
      height: { ideal: constraints?.height ?? 360 },
      facingMode: 'environment',
    },
    audio: false,
  });
}

export function stopMediaStreamSafely(stream: MediaStream | null | undefined): void {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // Ignore cleanup errors during unmount
    }
  }
}
