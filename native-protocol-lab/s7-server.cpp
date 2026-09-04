#include <atomic>
#include <chrono>
#include <csignal>
#include <cstdint>
#include <cstring>
#include <iostream>
#include <thread>

#include "s7_server.h"
#include "s7_types.h"

namespace {
std::atomic<bool> running(true);
void stop(int) { running = false; }
}

int main(int argc, char **argv)
{
    const char *host = argc > 1 ? argv[1] : "0.0.0.0";
    static uint8_t db1[32768] = {0};
    db1[0] = 0x00;
    db1[1] = 0x64;

    TSnap7Server server;
    int result = server.RegisterArea(srvAreaDB, 1, db1, sizeof(db1));
    if(result != 0)
    {
        std::cerr << "S7 DB1 registration failed: " << result << std::endl;
        return 1;
    }
    result = server.StartTo(host);
    if(result != 0)
    {
        std::cerr << "S7 server start failed: " << result << std::endl;
        return 1;
    }

    std::signal(SIGINT, stop);
    std::signal(SIGTERM, stop);
    std::cout << "S7 protocol simulator listening on " << host << ":102" << std::endl;
    while(running)
    {
        std::this_thread::sleep_for(std::chrono::milliseconds(200));
    }
    return 0;
}
