#ifndef QLX_PROFILE_H
#define QLX_PROFILE_H

#ifdef __cplusplus
extern "C" {
#endif

/* Input: NUL-terminated UTF-8 JSON describing a single QLX fixture mode.
 * Output: read-only NUL-terminated JSON (including any mode diagnostics);
 * NULL means invalid JSON/input or an internal failure.
 * Free each non-NULL result once with qlx_profile_free, not free(). */
char *qlx_profile_describe_json(const char *input);
void qlx_profile_free(char *output);

#ifdef __cplusplus
}
#endif

#endif
