#include <signal.h>
#include <stdio.h>
#include <stdlib.h>

#include "open62541.h"

static volatile UA_Boolean running = true;
static void stop_handler(int signal_number)
{
    (void)signal_number;
    running = false;
}

int main(int argc, char **argv)
{
    const UA_UInt16 port = argc > 1 ? (UA_UInt16)atoi(argv[1]) : 4840;
    UA_ServerConfig config = {0};
    UA_StatusCode result = UA_ServerConfig_setMinimal(&config, port, NULL);
    if(result != UA_STATUSCODE_GOOD)
    {
        return 1;
    }
    UA_UsernamePasswordLogin login = {
        UA_STRING_STATIC("operator"),
        UA_STRING_STATIC("vplc-secret")
    };
    const UA_ByteString policy_uri = config.securityPolicies[config.securityPoliciesSize - 1].policyUri;
    result = UA_AccessControl_default(&config, true, &policy_uri, 1, &login);
    if(result != UA_STATUSCODE_GOOD)
    {
        return 1;
    }
    UA_Server *server = UA_Server_newWithConfig(&config);
    if(!server) return 1;

    const UA_UInt16 namespace_index = UA_Server_addNamespace(server, "urn:industrial-virtual-plc");
    UA_VariableAttributes attributes = UA_VariableAttributes_default;
    UA_Float value = 6.2f;
    UA_Variant_setScalar(&attributes.value, &value, &UA_TYPES[UA_TYPES_FLOAT]);
    attributes.displayName = UA_LOCALIZEDTEXT((char *)"zh-CN", (char *)"Acceptance.Value");
    attributes.accessLevel = UA_ACCESSLEVELMASK_READ | UA_ACCESSLEVELMASK_WRITE;

    result = UA_Server_addVariableNode(
        server,
        UA_NODEID_STRING(namespace_index, (char *)"Acceptance.Value"),
        UA_NODEID_NUMERIC(0, UA_NS0ID_OBJECTSFOLDER),
        UA_NODEID_NUMERIC(0, UA_NS0ID_ORGANIZES),
        UA_QUALIFIEDNAME(namespace_index, (char *)"Acceptance.Value"),
        UA_NODEID_NUMERIC(0, UA_NS0ID_BASEDATAVARIABLETYPE),
        attributes,
        NULL,
        NULL);
    if(result != UA_STATUSCODE_GOOD)
    {
        UA_Server_delete(server);
        return 1;
    }

    signal(SIGINT, stop_handler);
    signal(SIGTERM, stop_handler);
    printf("OPC-UA protocol simulator listening on 0.0.0.0:%u, ns=%u;s=Acceptance.Value\n", port, namespace_index);
    result = UA_Server_run(server, &running);
    UA_Server_delete(server);
    return result == UA_STATUSCODE_GOOD ? 0 : 1;
}
