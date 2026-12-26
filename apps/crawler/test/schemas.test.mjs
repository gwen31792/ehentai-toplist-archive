import assert from 'node:assert/strict'
import { test } from 'node:test'

import { galleryDetailsSchema, parsedGallerySchema, parsedToplistItemSchema } from '../src/schemas.ts'

const gallery = {
  gallery_id: 101,
  gallery_name: 'Test',
  gallery_url: 'https://e-hentai.org/g/101/0123456789/',
  published_time: null,
}
const details = {
  tags: null,
  galleryType: null,
  publishedTime: null,
  uploader: null,
  galleryLength: null,
  rating: 4.5,
  torrentsUrl: null,
  previewUrl: null,
}

test('画廊 ID 和页数为正整数，排名包含 1 和 1,000 两个端点', () => {
  const item = { gallery_id: 101, rank: 1, points: 0, list_date: '2026-06-15', period_type: 'day' }
  for (const rank of [1, 200, 201, 1000]) assert.equal(parsedToplistItemSchema.parse({ ...item, rank }).rank, rank)
  for (const rank of [0, 1.5, 1001]) assert.equal(parsedToplistItemSchema.safeParse({ ...item, rank }).success, false)
  for (const id of [-1, 0, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    const gallery_url = `https://e-hentai.org/g/${id}/abc/`
    assert.equal(parsedGallerySchema.safeParse({ ...gallery, gallery_id: id, gallery_url }).success, false)
    assert.equal(parsedToplistItemSchema.safeParse({ ...item, gallery_id: id }).success, false)
    assert.equal(galleryDetailsSchema.safeParse({ ...details, galleryLength: id }).success, false)
  }
})

test('榜单与详情只接受原站种子页链接', () => {
  const valid = 'https://e-hentai.org/gallerytorrents.php?gid=101&t=0123456789'
  assert.equal(parsedGallerySchema.parse({ ...gallery, torrents_url: valid }).torrents_url, valid)
  assert.equal(galleryDetailsSchema.parse({ ...details, torrentsUrl: valid }).torrentsUrl, valid)
  for (const url of [
    'mailto:test@example.org',
    valid.replace('https:', 'http:'),
    valid.replace('e-hentai.org', 'e-hentai.org.example.org'),
    valid.replace('gallerytorrents.php', 'other.php'),
    valid.replace('gid=101', 'gid=0'),
    valid.split('&')[0],
  ]) {
    assert.equal(parsedGallerySchema.safeParse({ ...gallery, torrents_url: url }).success, false, url)
    assert.equal(galleryDetailsSchema.safeParse({ ...details, torrentsUrl: url }).success, false, url)
  }
})

test('预览图使用 ehgt.org 的 HTTPS 链接，详情缺图时跳过占位值', () => {
  const valid = 'https://ehgt.org/w/01/370/52871-unblcotr.webp'
  assert.equal(parsedGallerySchema.parse({ ...gallery, preview_url: valid }).preview_url, valid)
  assert.equal(galleryDetailsSchema.parse({ ...details, previewUrl: valid }).previewUrl, valid)
  assert.equal(parsedGallerySchema.parse({ ...gallery, preview_url: 'unavailable' }).preview_url, 'unavailable')
  assert.equal(galleryDetailsSchema.parse({ ...details, previewUrl: 'unavailable' }).previewUrl, null)
  for (const url of ['data:,test', 'http://ehgt.org/a', 'https://ehgt.org.example.org/a', 'https://user@ehgt.org/a']) {
    assert.equal(parsedGallerySchema.safeParse({ ...gallery, preview_url: url }).success, false, url)
    assert.equal(galleryDetailsSchema.safeParse({ ...details, previewUrl: url }).success, false, url)
  }
})
