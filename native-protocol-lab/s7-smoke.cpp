#include <cstdint>
#include <iostream>

#include "s7_client.h"

int main()
{
    TSnap7Client client;
    int result = client.ConnectTo("127.0.0.1", 0, 2);
    if(result != 0)
    {
        std::cerr << "S7 connect failed: " << result << std::endl;
        return 1;
    }
    uint8_t value[2] = {0};
    result = client.DBRead(1, 0, sizeof(value), value);
    if(result != 0 || value[0] != 0x00 || value[1] != 0x64)
    {
        std::cerr << "S7 DB1 read failed: " << result << std::endl;
        return 1;
    }
    uint8_t written[2] = {0x00, 0x65};
    result = client.DBWrite(1, 0, sizeof(written), written);
    if(result != 0)
    {
        std::cerr << "S7 DB1 write failed: " << result << std::endl;
        return 1;
    }
    value[0] = 0;
    value[1] = 0;
    result = client.DBRead(1, 0, sizeof(value), value);
    if(result != 0 || value[0] != 0x00 || value[1] != 0x65)
    {
        std::cerr << "S7 DB1 readback failed: " << result << std::endl;
        return 1;
    }
    std::cout << "PASS S7 native protocol read/write" << std::endl;
    return 0;
}
