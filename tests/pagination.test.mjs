import test from "node:test";
import assert from "node:assert/strict";
import { paginate, paginationMarkers } from "../src/lib/pagination.ts";

test("pagination: slices pages and clamps out-of-range page numbers", () => {
  const items = Array.from({ length: 21 }, (_, index) => index + 1);

  const first = paginate(items, 1, 8);
  assert.deepEqual(first.items, [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(first.page, 1);
  assert.equal(first.pageCount, 3);
  assert.equal(first.total, 21);
  assert.equal(first.from, 1);
  assert.equal(first.to, 8);

  const middle = paginate(items, 2, 8);
  assert.deepEqual(middle.items, [9, 10, 11, 12, 13, 14, 15, 16]);
  assert.equal(middle.page, 2);
  assert.equal(middle.from, 9);
  assert.equal(middle.to, 16);

  const last = paginate(items, 3, 8);
  assert.deepEqual(last.items, [17, 18, 19, 20, 21]);
  assert.equal(last.page, 3);
  assert.equal(last.from, 17);
  assert.equal(last.to, 21);

  assert.equal(paginate(items, 99, 8).page, 3);
  assert.equal(paginate(items, 0, 8).page, 1);
  assert.equal(paginate(items, -4, 8).page, 1);

  const empty = paginate([], 4, 8);
  assert.deepEqual(empty.items, []);
  assert.equal(empty.page, 1);
  assert.equal(empty.pageCount, 1);
  assert.equal(empty.total, 0);
  assert.equal(empty.from, 0);
  assert.equal(empty.to, 0);
});

test("pagination markers show pages around the current page with ellipses", () => {
  assert.deepEqual(paginationMarkers(1, 1), [1]);
  assert.deepEqual(paginationMarkers(2, 4), [1, 2, 3, 4]);
  assert.deepEqual(paginationMarkers(1, 10), [1, 2, 3, 4, "ellipsis", 10]);
  assert.deepEqual(paginationMarkers(5, 10), [1, "ellipsis", 4, 5, 6, "ellipsis", 10]);
  assert.deepEqual(paginationMarkers(10, 10), [1, "ellipsis", 7, 8, 9, 10]);
  assert.deepEqual(paginationMarkers(99, 10), [1, "ellipsis", 7, 8, 9, 10]);
});
