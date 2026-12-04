/** One artifact revision returned by the engine. */
export interface ArtifactContent {
  artifactId: string;
  kind: string;
  revision: number;
  mimeType: string;
  encoding: string;
  content: string;
}
