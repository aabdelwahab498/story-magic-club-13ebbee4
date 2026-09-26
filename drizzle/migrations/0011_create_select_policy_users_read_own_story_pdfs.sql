CREATE POLICY "Users read own story PDFs"
ON storage.objects
FOR SELECT
TO authenticated
USING (
  bucket_id = 'story-pdfs'
  AND (storage.foldername(name))[1] = (auth.uid())::text
);