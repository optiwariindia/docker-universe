import type {
  ContainerAction,
  ContainerDetail,
  ContainerLogLine,
  ContainerStats,
  ContainerSummary,
  DockerEventItem,
  HostInfo,
  HostMetrics,
  ImageSummary,
  ImageUpdateInfo,
  ImageUpdateResult,
  NetworkDetail,
  NetworkSummary,
  PruneImagesResult,
  PruneVolumesResult,
  UpdateExecutionItemResult,
  VolumeDetail,
  VolumeSummary,
} from '@docker-universe/shared';

export interface LogQueryOptions {
  tail?: number;
  since?: number;
  search?: string;
  stream?: 'all' | 'stdout' | 'stderr';
}

export interface DockerAdapter {
  readonly mode: 'dockerode' | 'mock' | 'agent';
  readonly hostId: string;
  readonly readOnly: boolean;

  ping(): Promise<boolean>;
  getHostInfo(): Promise<HostInfo>;
  getHostMetrics(): Promise<HostMetrics>;

  listContainers(includeStats?: boolean): Promise<ContainerSummary[]>;
  inspectContainer(id: string): Promise<ContainerDetail>;
  getContainerStats(id: string): Promise<ContainerStats>;
  getContainerLogs(id: string, options?: LogQueryOptions): Promise<ContainerLogLine[]>;
  streamContainerLogs(
    id: string,
    tail: number,
    onLine: (line: ContainerLogLine) => void,
    onError: (err: Error) => void,
  ): Promise<() => void>;

  performContainerAction(id: string, action: ContainerAction, timeoutSeconds?: number): Promise<void>;

  listNetworks(): Promise<NetworkSummary[]>;
  inspectNetwork(id: string): Promise<NetworkDetail>;

  listVolumes(): Promise<VolumeSummary[]>;
  inspectVolume(name: string): Promise<VolumeDetail>;
  removeVolume(name: string): Promise<void>;
  pruneUnusedVolumes(names?: string[]): Promise<PruneVolumesResult>;

  listImages(): Promise<ImageSummary[]>;
  pruneImages(danglingOnly?: boolean): Promise<PruneImagesResult>;

  checkImageUpdate(imageRef: string, localImageId?: string): Promise<ImageUpdateInfo>;
  pullImage(imageRef: string): Promise<ImageUpdateResult>;
  updateContainer(id: string): Promise<UpdateExecutionItemResult>;

  subscribeEvents(
    onEvent: (event: DockerEventItem) => void,
    onError: (err: Error) => void,
  ): Promise<() => void>;
}
