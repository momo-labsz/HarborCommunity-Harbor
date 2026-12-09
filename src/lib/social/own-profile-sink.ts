export type OwnProfileFields = {
  handle?: string;
  isOwner?: boolean;
  shareActivity?: boolean;
  private?: boolean;
};

type Sink = (summary: OwnProfileFields) => void;
let sink: Sink | null = null;

/** Profile reads report here without importing the sharing store, which depends on the session layer. */
export function reportOwnProfile(summary: OwnProfileFields): void {
  sink?.(summary);
}

export function setOwnProfileSink(next: Sink | null): void {
  sink = next;
}
