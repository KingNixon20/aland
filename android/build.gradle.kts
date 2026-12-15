buildscript {
    repositories {
        google()
        mavenCentral()
        maven("https://chaquo.com/maven")
    }
    dependencies {
        classpath("com.chaquo.python:gradle:17.2.0")
    }
}

plugins {
    id("com.android.application") version "8.7.3" apply false
}
