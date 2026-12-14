package com.example;

public class App {
    private final Service service = new Service();

    public String run(String name) {
        return service.greet(name);
    }
}
