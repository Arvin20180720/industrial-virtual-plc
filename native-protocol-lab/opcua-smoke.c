#include <math.h>
#include <stdio.h>

#include "open62541.h"

int main()
{
    UA_Client *client = UA_Client_new();
    if(!client) return 1;
    UA_ClientConfig_setDefault(UA_Client_getConfig(client));
    UA_StatusCode result = UA_Client_connect(client, "opc.tcp://127.0.0.1:4840");
    if(result != UA_STATUSCODE_GOOD)
    {
        UA_Client_delete(client);
        return 1;
    }

    const UA_NodeId node_id = UA_NODEID_STRING(2, (char *)"Acceptance.Value");
    UA_Variant value;
    UA_Variant_init(&value);
    result = UA_Client_readValueAttribute(client, node_id, &value);
    if(result != UA_STATUSCODE_GOOD || !UA_Variant_hasScalarType(&value, &UA_TYPES[UA_TYPES_FLOAT]))
    {
        UA_Variant_clear(&value);
        UA_Client_delete(client);
        return 1;
    }
    UA_Variant_clear(&value);

    UA_Float next = 6.5f;
    result = UA_Client_writeValueAttribute_scalar(client, node_id, &next, &UA_TYPES[UA_TYPES_FLOAT]);
    if(result != UA_STATUSCODE_GOOD)
    {
        UA_Client_delete(client);
        return 1;
    }
    UA_Variant_init(&value);
    result = UA_Client_readValueAttribute(client, node_id, &value);
    if(result != UA_STATUSCODE_GOOD
       || !UA_Variant_hasScalarType(&value, &UA_TYPES[UA_TYPES_FLOAT])
       || fabsf(*(UA_Float *)value.data - next) > 0.001f)
    {
        UA_Variant_clear(&value);
        UA_Client_delete(client);
        return 1;
    }
    UA_Variant_clear(&value);
    UA_Client_disconnect(client);
    UA_Client_delete(client);

    client = UA_Client_new();
    if(!client) return 1;
    UA_ClientConfig_setDefault(UA_Client_getConfig(client));
    result = UA_Client_connectUsername(client, "opc.tcp://127.0.0.1:4840", "operator", "vplc-secret");
    if(result != UA_STATUSCODE_GOOD)
    {
        UA_Client_delete(client);
        return 1;
    }
    UA_Client_disconnect(client);
    UA_Client_delete(client);
    puts("PASS OPC-UA native protocol read/write");
    return 0;
}
