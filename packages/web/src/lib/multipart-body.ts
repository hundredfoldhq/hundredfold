/**
 * A form as the multipart bytes a browser would send.
 *
 * The native transport hands request bodies to the shell as bytes. WebKitGTK, the Linux desktop app's web view, will not
 * read a form that holds a file back out of a `Response` ("Unable to read form data blob"), so every upload failed
 * there. It does read the files themselves, which is all this needs.
 */
export function multipartBody(form: FormData): { body: Blob; contentType: string } {
  const boundary = `----HundredfoldFormBoundary${crypto.randomUUID().replaceAll("-", "")}`
  const parts: BlobPart[] = []
  form.forEach((value, name) => {
    const disposition = `--${boundary}\r\nContent-Disposition: form-data; name="${escapeName(withCrlf(name))}"`
    if (typeof value === "string") {
      parts.push(`${disposition}\r\n\r\n${withCrlf(value)}\r\n`)
      return
    }
    const type = value.type || "application/octet-stream"
    parts.push(`${disposition}; filename="${escapeName(value.name)}"\r\nContent-Type: ${type}\r\n\r\n`, value, "\r\n")
  })
  parts.push(`--${boundary}--\r\n`)
  return { body: new Blob(parts), contentType: `multipart/form-data; boundary=${boundary}` }
}

/** The HTML standard's escaping for a field or file name, which also keeps either from starting a header of its own. */
function escapeName(name: string): string {
  return name.replaceAll("\n", "%0A").replaceAll("\r", "%0D").replaceAll('"', "%22")
}

function withCrlf(text: string): string {
  return text.replace(/\r\n|\r|\n/g, "\r\n")
}
