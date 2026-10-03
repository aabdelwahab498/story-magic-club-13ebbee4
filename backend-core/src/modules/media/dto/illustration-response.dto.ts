export class IllustrationResponseDto {
  pageNumber: number;
  /** Fresh short-lived signed URL; never persist. */
  imageUrl: string | null;
  /** Canonical object path in story-images. */
  storagePath?: string | null;
  status: string;
}
