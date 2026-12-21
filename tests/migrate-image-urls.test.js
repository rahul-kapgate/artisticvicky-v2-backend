import test from "node:test";
import assert from "node:assert/strict";
import { mapLegacyUrl, transformValue } from "../scripts/migrate-image-urls.js";

const config = { awsBucket: "legacy-bucket", awsRegion: "ap-south-1" };
const base = "https://project.supabase.co/storage/v1/object/public/artisticvicky-assets/";
const storage = { getPublicUrl: key => ({ data: { publicUrl: base + key } }) };
const s3 = "https://legacy-bucket.s3.ap-south-1.amazonaws.com/";
const convert = (v, keys = new Set()) => mapLegacyUrl(v, config, storage, keys);

test("preserves all five original folder paths and filename case", () => {
  for (const key of ["Courses-images/A.jpg", "masterclass-images/a.png",
    "students-artworks/A.jpg", "mock-test-images/1/A.jpg", "pyq-images/4/A.jpg"]) {
    const keys = new Set();
    assert.equal(convert(s3 + key, keys), base + key);
    assert.deepEqual([...keys], [key]);
  }
});
test("decodes object key and supports global and path-style source URLs", () => {
  for (const url of [
    s3 + "Courses-images/A%20B.png",
    "https://legacy-bucket.s3.amazonaws.com/Courses-images/A%20B.png",
    "https://s3.ap-south-1.amazonaws.com/legacy-bucket/Courses-images/A%20B.png",
  ]) assert.equal(convert(url), base + "Courses-images/A B.png");
});
test("leaves unrelated, empty and already migrated URLs alone", () => {
  for (const url of [null, "", base + "Courses-images/a.png",
    "https://other.s3.ap-south-1.amazonaws.com/Courses-images/a.png",
    "https://legacy-bucket.s3.ap-south-1.amazonaws.com.evil.test/Courses-images/a.png"]) {
    assert.equal(convert(url), url);
  }
});
test("rejects unknown prefixes, unsafe object paths and mismatched regions", () => {
  assert.throws(() => convert(s3 + "unknown/a.png"), /Unrecognized/);
  assert.throws(() => convert(s3 + "Courses-images/%2E%2E%2Fother/a.png"), /unsafe/);
  assert.throws(() => convert("https://legacy-bucket.s3.us-east-1.amazonaws.com/Courses-images/a.png"), /Unexpected/);
});
test("updates only snapshot image_url properties without changing answers or ordering", () => {
  const snapshot = [{ id: 1, question_text: s3 + "pyq-images/4/a.png",
    image_url: s3 + "mock-test-images/1/a.png", options: [{ id: 1, text: "A" }],
    correct_option_id: 1 }, { id: 2, image_url: null }];
  const changed = transformValue(snapshot, "question_snapshot", convert);
  assert.deepEqual(changed, [{ ...snapshot[0], image_url: base + "mock-test-images/1/a.png" }, snapshot[1]]);
  assert.equal(snapshot[0].image_url, s3 + "mock-test-images/1/a.png");
});
test("unexpected snapshot shapes block migration rather than losing data", () => {
  assert.throws(() => transformValue("[]", "question_snapshot", convert), /format/);
  assert.equal(transformValue(null, "question_snapshot", convert), null);
});
