#include "qlx_profile.h"
#include <assert.h>
#include <stddef.h>
#include <string.h>

int main(void) {
    char *result = qlx_profile_describe_json(
        "{\"slots\":[{\"param\":\"cct\",\"ch\":1,\"bits\":16}]}");
    assert(result != NULL);
    assert(strstr(result, "\"role\":\"fine\"") != NULL);
    assert(strstr(result, "\"unit\":\"K\"") != NULL);
    qlx_profile_free(result);
    assert(qlx_profile_describe_json("{") == NULL);
    qlx_profile_free(NULL);
    return 0;
}
