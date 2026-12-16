export declare const REMOTE_PART_VISIBILITY: readonly {
  readonly type: string;
  readonly hiddenWhenTrue: readonly string[];
}[];

export declare function isVisibleRemoteMessagePart(part: unknown): boolean;
