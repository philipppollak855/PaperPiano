cmake_minimum_required(VERSION 3.22.1)
project("paperpiano_audio" LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

find_package(oboe REQUIRED CONFIG)
find_library(log-lib log)
find_library(android-lib android)

add_library(
    paperpiano_audio
    SHARED
    audio_engine.cpp
)

target_include_directories(
    paperpiano_audio
    PRIVATE
    ${CMAKE_CURRENT_SOURCE_DIR}
)

target_link_libraries(
    paperpiano_audio
    oboe::oboe
    ${log-lib}
    ${android-lib}
)
