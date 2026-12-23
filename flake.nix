{
  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";
    flake-parts.url = "github:hercules-ci/flake-parts";
    treefmt-nix = {
      url = "github:numtide/treefmt-nix";
      inputs.nixpkgs.follows = "nixpkgs";
    };
    devshell = {
      url = "github:numtide/devshell";
      inputs.nixpkgs.follows = "nixpkgs";
    };
  };

  outputs =
    inputs@{ flake-parts, ... }:
    flake-parts.lib.mkFlake { inherit inputs; } {
      imports = [
        inputs.devshell.flakeModule
        inputs.treefmt-nix.flakeModule
      ];
      systems = [
        "x86_64-linux"
        "aarch64-linux"
      ];
      perSystem =
        {
          config,
          lib,
          pkgs,
          ...
        }:
        {
          # `nix fmt`, `treefmt` in the devshell and checks.treefmt.
          treefmt = {
            projectRootFile = "flake.nix";
            programs = {
              nixfmt.enable = true;
              shfmt = {
                enable = true;
                indent_size = 2;
              };
              dockerfmt.enable = true;
              prettier = {
                enable = true;
                includes = [
                  "*.html"
                  "*.md"
                  "*.yaml"
                  "*.yml"
                ];
              };
            };
            # Not programs.biome: it hands biome a config generated from its own
            # settings, in place of biome.json.
            settings.formatter.biome = {
              command = lib.getExe pkgs.biome;
              options = [
                "format"
                "--write"
                "--no-errors-on-unmatched"
                "--vcs-enabled=false"
              ];
              includes = [
                "*.ts"
                "*.js"
                "*.json"
                "*.css"
              ];
            };
          };

          devshells.default.packages = with pkgs; [
            nodejs
            web-ext
            unzip
            typescript-language-server
            nixfmt
            biome
            config.treefmt.build.wrapper
            jq
          ];
        };
    };
}
