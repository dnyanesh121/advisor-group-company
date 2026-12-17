// CloudFront Function (runtime cloudfront-js-2.0), viewer-request, default cache behaviour of
// the website distribution. The S3 equivalent of Netlify's "/*  /index.html  200"
// (frontend/public/_redirects): React Router handles every page route in the browser.
//
// - A path whose last segment has no "." is a page route (/, /loans, /loans/, /unknown): it is
//   answered with /index.html and status 200, as on Netlify. Unknown routes show the app's own
//   "page not found" page (App.jsx catch-all route).
// - A path whose last segment has a "." is a file (/assets/index-abc.js, /robots.txt): it is
//   fetched as is, so a missing file stays an error instead of returning HTML with status 200.
// - The query string is untouched.
//
// Tested in frontend/tests/cloudfront.test.js. Publish with the commands in README.md.
function handler(event) {
  var request = event.request;
  var uri = request.uri;
  var last = uri.substring(uri.lastIndexOf('/') + 1);
  if (last.indexOf('.') === -1) {
    request.uri = '/index.html';
  }
  return request;
}
