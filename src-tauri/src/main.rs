//! Cnida desktop: starts the app of the `cnida_lib` crate.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    cnida_lib::run();
}
