// POST /api/v1/playback/sessions is the versioned name of POST /api/playback: authenticates the
// viewer, checks the chosen source against their own access, and returns a stream URL.
export { POST } from "@/app/api/playback/route";
