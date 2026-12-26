-- ============================================================================
-- CROWNRANK — Supabase Storage (소셜 피드 사진 버킷)
--
-- 실행 방법: schema.sql 실행 후, SQL Editor에 이 파일 전체를 붙여넣고 Run.
--
-- 버킷: feed-images (공개 읽기)
--   * 최대 3MB, 이미지 MIME(jpeg/png/webp/gif)만 허용
--   * 업로드는 로그인한 본인 폴더(feed-images/<user_id>/...)에만 가능
--   * 수정/삭제도 본인 폴더만 가능
-- ============================================================================

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'feed-images',
  'feed-images',
  true,
  3145728, -- 3 MB
  array['image/jpeg', 'image/png', 'image/webp', 'image/gif']
)
on conflict (id) do update
  set public             = excluded.public,
      file_size_limit    = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- 1) 누구나 읽기 (공개 버킷)
drop policy if exists "feed_images_public_read" on storage.objects;
create policy "feed_images_public_read"
  on storage.objects for select
  to anon, authenticated
  using (bucket_id = 'feed-images');

-- 2) 로그인 유저: 본인 폴더에만, 이미지 확장자만 업로드
drop policy if exists "feed_images_upload_own_folder" on storage.objects;
create policy "feed_images_upload_own_folder"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'feed-images'
    and (storage.foldername(name))[1] = auth.uid()::text
    and lower(storage.extension(name)) in ('jpg', 'jpeg', 'png', 'webp', 'gif')
  );

-- 3) 로그인 유저: 본인 폴더 파일만 수정(덮어쓰기)
drop policy if exists "feed_images_update_own_folder" on storage.objects;
create policy "feed_images_update_own_folder"
  on storage.objects for update
  to authenticated
  using (
    bucket_id = 'feed-images'
    and (storage.foldername(name))[1] = auth.uid()::text
  )
  with check (
    bucket_id = 'feed-images'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

-- 4) 로그인 유저: 본인 폴더 파일만 삭제
drop policy if exists "feed_images_delete_own_folder" on storage.objects;
create policy "feed_images_delete_own_folder"
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'feed-images'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

-- 확인용
-- select id, name, public, file_size_limit, allowed_mime_types from storage.buckets where id = 'feed-images';
