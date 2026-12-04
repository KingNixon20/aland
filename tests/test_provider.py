"""Provider settings and request-builder tests. Run: python3 tests/test_provider.py"""
import io
import json
import socket
import sys
import unittest
import urllib.error
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import server


class ProviderCatalogTests(unittest.TestCase):
    def test_free_providers_are_offered(self):
        ids = [preset["id"] for preset in server.provider_options()]
        for provider_id in ("gemini", "openrouter", "groq", "mistral", "cerebras",
                            "huggingface", "github", "together", "deepseek", "ollama"):
            self.assertIn(provider_id, ids)

    def test_aliases_and_legacy_fields_resolve(self):
        self.assertEqual(server.canonical_provider_id("google"), "gemini")
        self.assertEqual(server.canonical_provider_id("github-models"), "github")
        self.assertEqual(server.canonical_provider_id("together-ai"), "together")
        self.assertEqual(server.canonical_provider_id(None, "gemini"), "gemini")
        self.assertEqual(
            server.canonical_provider_id(None, "openai", "https://openrouter.ai/api/v1"),
            "openrouter",
        )

    def test_string_booleans_are_parsed(self):
        self.assertFalse(server.as_bool("false"))
        self.assertFalse(server.as_bool("0"))
        self.assertTrue(server.as_bool("true"))
        self.assertTrue(server.as_bool(None, True))


class ProviderRequestTests(unittest.TestCase):
    def test_tool_schema_prompts_are_not_truncated(self):
        # The AWAKE tool-schema block is ~12K chars; download_image sits past
        # the old 8000-char cutoff, which made the model think it had no
        # browser or download tools.
        schema_tail = '{"name": "download_image"}, {"name": "browser_open"}'
        system = ("x" * 13000) + schema_tail
        kept_system, kept_user = server.prompt_texts({"system": system, "user": "u" * 20000})
        self.assertIn("download_image", kept_system)
        self.assertIn("browser_open", kept_system)
        self.assertEqual(len(kept_user), 20000)
        self.assertGreaterEqual(server.MAX_SYSTEM_CHARS, 20000)

    def test_gemini_request_and_response(self):
        cfg = server.resolve_provider_config({"provider": "gemini", "apiKey": "k"})
        url, headers, payload = server.build_provider_request(cfg, "sys", "hello")
        self.assertEqual(
            url,
            "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent",
        )
        self.assertEqual(headers["x-goog-api-key"], "k")
        self.assertEqual(payload["systemInstruction"]["parts"][0]["text"], "sys")
        self.assertEqual(payload["contents"][0]["parts"][0]["text"], "hello")
        self.assertEqual(
            server.extract_provider_text(cfg, {"candidates": [{"content": {"parts": [{"text": "hi"}]}}]}),
            "hi",
        )

    def test_gemini_root_base_url_is_versioned(self):
        cfg = server.resolve_provider_config({
            "provider": "gemini",
            "baseUrl": "https://generativelanguage.googleapis.com",
            "model": "models/gemini-2.0-flash",
            "apiKey": "k",
        })
        url, _headers, _payload = server.build_provider_request(cfg, "", "x")
        self.assertIn("/v1beta/models/gemini-2.0-flash:generateContent", url)

    def test_openrouter_attribution_headers(self):
        cfg = server.resolve_provider_config({"provider": "openrouter", "apiKey": "k"})
        url, headers, payload = server.build_provider_request(cfg, "s", "u")
        self.assertEqual(url, "https://openrouter.ai/api/v1/chat/completions")
        self.assertEqual(headers["authorization"], "Bearer k")
        self.assertEqual(headers["X-Title"], "ALand")
        self.assertEqual([message["role"] for message in payload["messages"]], ["system", "user"])

    def test_free_openai_compatible_providers(self):
        for provider_id in ("groq", "mistral", "cerebras", "huggingface", "github", "together"):
            cfg = server.resolve_provider_config({"provider": provider_id, "apiKey": "k"})
            url, headers, _payload = server.build_provider_request(cfg, "s", "u")
            self.assertTrue(url.endswith("/chat/completions"), provider_id)
            self.assertEqual(headers["authorization"], "Bearer k")
            self.assertEqual(server.extract_provider_text(cfg, {"choices": [{"message": {"content": "ok"}}]}), "ok")

    def test_keyless_local_provider(self):
        cfg = server.resolve_provider_config({"provider": "ollama"})
        self.assertFalse(server.config_requires_key(cfg))
        _url, headers, _payload = server.build_provider_request(cfg, "s", "u")
        self.assertNotIn("authorization", headers)

    def test_custom_protocol_and_keyless_form_values(self):
        gemini = server.resolve_provider_config({
            "provider": "custom", "kind": "gemini", "baseUrl": "https://example.com/v1beta",
            "model": "gemini-2.0-flash", "apiKey": "k",
        })
        self.assertEqual(gemini["protocol"], "gemini")
        keyless = server.resolve_provider_config({
            "provider": "custom", "kind": "anthropic", "baseUrl": "https://example.com",
            "model": "claude", "requiresKey": "false",
        })
        self.assertEqual(keyless["protocol"], "anthropic")
        self.assertFalse(keyless["requiresKey"])
        self.assertEqual(keyless["apiKey"], "")

    def test_deepseek_uses_v41_flash_with_low_thinking(self):
        cfg = server.resolve_provider_config({"provider": "deepseek", "apiKey": "k"})
        self.assertEqual(cfg["protocol"], "openai")
        self.assertEqual(cfg["baseUrl"], "https://api.deepseek.com")
        self.assertEqual(cfg["model"], "deepseek-flash")
        url, headers, payload = server.build_provider_request(cfg, "sys", "hello")
        self.assertEqual(url, "https://api.deepseek.com/chat/completions")
        self.assertEqual(headers["authorization"], "Bearer k")
        self.assertEqual(payload["model"], "deepseek-flash")
        self.assertEqual(payload["thinking"], {"type": "enabled"})
        self.assertEqual(payload["reasoning_effort"], "low")
        self.assertGreaterEqual(payload["max_tokens"], 2000)
        self.assertEqual(server.canonical_provider_id("deep-seek"), "deepseek")

    def test_mimo_token_plan_preset_is_offered(self):
        ids = [preset["id"] for preset in server.provider_options()]
        self.assertIn("mimo", ids)
        self.assertIn("mimo", server.PROVIDER_ORDER)
        cfg = server.resolve_provider_config({"provider": "mimo", "apiKey": "tp-key"})
        self.assertEqual(cfg["protocol"], "openai")
        self.assertEqual(cfg["baseUrl"], "https://token-plan-sgp.xiaomimimo.com/v1")
        self.assertEqual(cfg["model"], "mimo-v2.6-flash")
        self.assertTrue(cfg["requiresKey"])
        url, headers, payload = server.build_provider_request(cfg, "sys", "hello")
        self.assertEqual(url, "https://token-plan-sgp.xiaomimimo.com/v1/chat/completions")
        self.assertEqual(headers["authorization"], "Bearer tp-key")
        self.assertEqual(payload["model"], "mimo-v2.6-flash")

    def test_mimo_token_plan_base_url_maps_to_the_preset(self):
        # Any empty/unknown provider id with a MiMo host resolves to the preset;
        # an explicit "custom" id stays custom (the user chose it deliberately).
        self.assertEqual(
            server.canonical_provider_id("", base_url="https://token-plan-sgp.xiaomimimo.com/v1"),
            "mimo",
        )
        self.assertEqual(
            server.canonical_provider_id("", base_url="https://token-plan-eu.xiaomimimo.com/v1"),
            "mimo",
        )
        self.assertEqual(server.canonical_provider_id("xiaomi"), "mimo")
        self.assertEqual(
            server.canonical_provider_id("custom", base_url="https://token-plan-sgp.xiaomimimo.com/v1"),
            "custom",
        )

    def test_mimo_legacy_custom_config_resolves_with_saved_key(self):
        legacy = {
            "provider": "custom",
            "protocol": "openai",
            "kind": "openai",
            "baseUrl": "https://token-plan-sgp.xiaomimimo.com/v1",
            "model": "mimo-v2.6-flash",
            "apiKey": "tp-legacy",
            "requiresKey": True,
        }
        cfg = server.resolve_provider_config({"provider": "mimo"}, legacy)
        self.assertEqual(cfg["provider"], "mimo")
        self.assertEqual(cfg["apiKey"], "tp-legacy")
        self.assertIn("mimo", cfg["apiKeys"])

    def test_thinking_mode_replays_reasoning_content_on_tool_turns(self):
        cfg = server.resolve_provider_config({"provider": "deepseek", "apiKey": "k"})
        messages = [
            {"role": "user", "content": "Please remember this."},
            {
                "role": "assistant", "content": "",
                "reasoning_content": "I should store this in memory before replying.",
                "tool_calls": [{
                    "id": "call_1", "type": "function",
                    "function": {"name": "remember", "arguments": '{"text":"tea"}'},
                }],
            },
            {"role": "tool", "tool_call_id": "call_1", "name": "remember", "content": "saved"},
        ]
        _url, _headers, payload = server.build_provider_request(
            cfg, "sys", "", messages=messages,
            tools=[{"name": "remember", "description": "Store a memory", "parameters": {"type": "object"}}],
        )
        assistant = [
            message for message in payload["messages"]
            if message.get("role") == "assistant" and message.get("tool_calls")
        ][0]
        self.assertEqual(assistant["reasoning_content"], "I should store this in memory before replying.")
        self.assertIn("reasoning_content", assistant)

    def test_thinking_mode_fills_missing_reasoning_content_with_empty_string(self):
        cfg = server.resolve_provider_config({"provider": "deepseek", "apiKey": "k"})
        messages = [
            {"role": "user", "content": "Please remember this."},
            {
                "role": "assistant", "content": "",
                "tool_calls": [{
                    "id": "call_1", "type": "function",
                    "function": {"name": "remember", "arguments": '{"text":"tea"}'},
                }],
            },
            {"role": "tool", "tool_call_id": "call_1", "name": "remember", "content": "saved"},
        ]
        _url, _headers, payload = server.build_provider_request(cfg, "sys", "", messages=messages)
        assistant = [
            message for message in payload["messages"]
            if message.get("role") == "assistant" and message.get("tool_calls")
        ][0]
        self.assertEqual(assistant["reasoning_content"], "")

    def test_provider_reasoning_is_extracted_from_responses_and_streams(self):
        openai = server.extract_provider_reasoning(
            {"protocol": "openai"},
            {"choices": [{"message": {"content": "Done", "reasoning_content": "hidden chain"}}]},
        )
        self.assertEqual(openai, "hidden chain")
        fallback = server.extract_provider_reasoning(
            {"protocol": "openai"},
            {"choices": [{"message": {"content": "Done", "reasoning": "alt chain"}}]},
        )
        self.assertEqual(fallback, "alt chain")
        lines = [
            b'data: {"choices":[{"delta":{"reasoning_content":"think "}}]}\n',
            b'data: {"choices":[{"delta":{"reasoning_content":"more "}}]}\n',
            b'data: {"choices":[{"delta":{"content":"answer"}}]}\n',
            b'data: [DONE]\n',
        ]
        text, _calls, _usage, _finish, reasoning = server.accumulate_openai_stream(
            io.BytesIO(b"".join(lines))
        )
        self.assertEqual(text, "answer")
        self.assertEqual(reasoning, "think more ")

    def test_tool_turns_allow_an_8192_token_output_budget(self):
        cfg = server.resolve_provider_config({"provider": "deepseek", "apiKey": "k"})
        _url, _headers, payload = server.build_provider_request(
            cfg, "s", "u", max_tokens=8192,
        )
        self.assertEqual(payload["max_tokens"], 8192)
        _url, _headers, clamped = server.build_provider_request(
            cfg, "s", "u", max_tokens=50000,
        )
        self.assertEqual(clamped["max_tokens"], server.MAX_PROVIDER_OUTPUT_TOKENS)

    def test_mimo_output_budget_is_110k_tokens(self):
        # MiMo's token-plan endpoint is allowed a far larger output budget than
        # the global 8K default.
        self.assertEqual(server.max_output_tokens_for("mimo"), 110000)
        self.assertEqual(server.MIMO_MAX_OUTPUT_TOKENS, 110000)
        cfg = server.resolve_provider_config({"provider": "mimo", "apiKey": "tp-key"})
        self.assertEqual(server.PROVIDERS["mimo"]["maxTokens"], 110000)
        _url, _headers, payload = server.build_provider_request(cfg, "s", "u", max_tokens=110000)
        self.assertEqual(payload["max_tokens"], 110000)
        _url, _headers, clamped = server.build_provider_request(cfg, "s", "u", max_tokens=500000)
        self.assertEqual(clamped["max_tokens"], 110000)
        _url, _headers, small = server.build_provider_request(cfg, "s", "u", max_tokens=2000)
        self.assertEqual(small["max_tokens"], 2000)
        # No explicit request falls back to the preset ceiling, not 600.
        _url, _headers, defaulted = server.build_provider_request(cfg, "s", "u")
        self.assertEqual(defaulted["max_tokens"], 110000)
        # Every other provider keeps the global 8K ceiling.
        self.assertEqual(server.max_output_tokens_for("deepseek"), server.MAX_PROVIDER_OUTPUT_TOKENS)
        self.assertEqual(server.max_output_tokens_for("openrouter"), server.MAX_PROVIDER_OUTPUT_TOKENS)
        self.assertEqual(server.max_output_tokens_for(""), server.MAX_PROVIDER_OUTPUT_TOKENS)

    def test_openai_compatible_tool_payload_keeps_webapp_schemas(self):
        cfg = server.resolve_provider_config({"provider": "deepseek", "apiKey": "k"})
        schema = {
            "type": "object",
            "required": ["slug", "files"],
            "properties": {
                "slug": {"type": "string", "minLength": 3, "maxLength": 40},
                "files": {"type": "array", "items": {"type": "object"}},
            },
        }
        tools = [{
            "type": "function",
            "function": {
                "name": "webapp_write_files",
                "description": "Write files into a scaffolded web app.",
                "parameters": schema,
            },
        }]
        _url, _headers, payload = server.build_provider_request(
            cfg, "s", "u", tools=tools,
        )
        sent = payload["tools"][0]["function"]
        self.assertEqual(sent["name"], "webapp_write_files")
        self.assertEqual(sent["parameters"]["type"], "object")
        self.assertEqual(sent["parameters"]["required"], ["slug", "files"])
        self.assertIn("files", sent["parameters"]["properties"])
        self.assertIn("slug", sent["parameters"]["properties"])

    def test_anthropic_request(self):
        cfg = server.resolve_provider_config({"provider": "anthropic", "apiKey": "k"})
        url, headers, payload = server.build_provider_request(cfg, "s", "u")
        self.assertEqual(url, "https://api.anthropic.com/v1/messages")
        self.assertEqual(headers["x-api-key"], "k")
        self.assertEqual(payload["system"], "s")

    def test_empty_system_prompt_is_omitted_for_every_protocol(self):
        openai = server.resolve_provider_config({"provider": "openrouter", "apiKey": "k"})
        _url, _headers, payload = server.build_provider_request(openai, "", "u")
        self.assertEqual([message["role"] for message in payload["messages"]], ["user"])

        anthropic = server.resolve_provider_config({"provider": "anthropic", "apiKey": "k"})
        _url, _headers, payload = server.build_provider_request(anthropic, "", "u")
        self.assertNotIn("system", payload)

        gemini = server.resolve_provider_config({"provider": "gemini", "apiKey": "k"})
        _url, _headers, payload = server.build_provider_request(gemini, "", "u")
        self.assertNotIn("systemInstruction", payload)

    def test_openai_tools_and_tool_choice_are_forwarded(self):
        cfg = server.resolve_provider_config({"provider": "deepseek", "apiKey": "k"})
        tools = [{
            "type": "function",
            "function": {
                "name": "decorate_room",
                "description": "Place an item",
                "parameters": {"type": "object", "properties": {"itemId": {"type": "string"}}},
            },
        }]
        _url, _headers, payload = server.build_provider_request(
            cfg, "sys", "place it", tools=tools, tool_choice="auto",
        )
        self.assertEqual(payload["tool_choice"], "auto")
        self.assertEqual(payload["tools"][0]["function"]["name"], "decorate_room")
        self.assertEqual(len(payload["tools"]), 1)

    def test_anthropic_and_gemini_tools_are_adapted(self):
        tools = [{
            "type": "function",
            "function": {
                "name": "buy_akea_item",
                "description": "Buy an item",
                "parameters": {"type": "object", "properties": {"itemId": {"type": "string"}}},
            },
        }]
        anthropic = server.resolve_provider_config({"provider": "anthropic", "apiKey": "k"})
        _url, _headers, payload = server.build_provider_request(anthropic, "s", "u", tools=tools)
        self.assertEqual(payload["tools"][0]["name"], "buy_akea_item")
        self.assertEqual(payload["tools"][0]["input_schema"]["type"], "object")
        self.assertEqual(payload["tool_choice"], {"type": "auto"})

        gemini = server.resolve_provider_config({"provider": "gemini", "apiKey": "k"})
        _url, _headers, payload = server.build_provider_request(gemini, "s", "u", tools=tools)
        self.assertEqual(payload["tools"][0]["functionDeclarations"][0]["name"], "buy_akea_item")
        self.assertEqual(payload["toolConfig"]["functionCallingConfig"]["mode"], "AUTO")

    def test_gemini_tool_schemas_drop_unsupported_json_schema_keys(self):
        parameters = {
            "$schema": "https://json-schema.org/draft/2020-12/schema",
            "$id": "urn:example:tool",
            "type": "object",
            "title": "Placement",
            "additionalProperties": False,
            "required": ["item", "where"],
            "definitions": {
                "point": {
                    "type": "object",
                    "additionalProperties": False,
                    "properties": {
                        "x": {"type": "number"},
                        "y": {"type": "number"},
                    },
                },
            },
            "properties": {
                "item": {"type": "string"},
                "where": {"$ref": "#/definitions/point"},
                "tags": {
                    "type": "array",
                    "items": {"type": "string", "additionalProperties": False},
                },
                "mode": {
                    "anyOf": [
                        {"type": "string"},
                        {"type": "object", "additionalProperties": False},
                    ],
                },
                "empty": {"type": "object", "additionalProperties": False},
            },
        }
        tools = [{
            "type": "function",
            "function": {
                "name": "place_item",
                "description": "Place an item",
                "parameters": parameters,
            },
        }]

        def assert_clean(schema):
            self.assertIsInstance(schema, dict)
            for key in ("additionalProperties", "$schema", "$id", "$defs", "definitions",
                        "title", "default", "$ref"):
                self.assertNotIn(key, schema)
            for child in (schema.get("properties") or {}).values():
                assert_clean(child)
            if isinstance(schema.get("items"), dict):
                assert_clean(schema["items"])
            for branch in ("anyOf", "oneOf", "allOf"):
                for item in schema.get(branch) or []:
                    assert_clean(item)

        gemini = server.resolve_provider_config({"provider": "gemini", "apiKey": "k"})
        _url, _headers, payload = server.build_provider_request(gemini, "s", "u", tools=tools)
        declaration = payload["tools"][0]["functionDeclarations"][0]
        self.assertEqual(declaration["name"], "place_item")
        clean = declaration["parameters"]
        assert_clean(clean)
        self.assertNotIn("title", clean)
        self.assertEqual(
            clean["properties"]["where"],
            {"type": "object", "properties": {"x": {"type": "number"}, "y": {"type": "number"}}},
        )
        self.assertEqual(clean["properties"]["empty"], {"type": "object"})
        self.assertEqual(clean["properties"]["mode"]["anyOf"][1], {"type": "object"})
        self.assertEqual(clean["properties"]["tags"]["items"], {"type": "string"})

        # The original schema is untouched for OpenAI/DeepSeek providers.
        self.assertIs(parameters["additionalProperties"], False)
        self.assertEqual(parameters["properties"]["where"], {"$ref": "#/definitions/point"})
        openai = server.resolve_provider_config({"provider": "deepseek", "apiKey": "k"})
        _url, _headers, openai_payload = server.build_provider_request(
            openai, "s", "u", tools=tools,
        )
        self.assertIs(
            openai_payload["tools"][0]["function"]["parameters"]["additionalProperties"],
            False,
        )

    def test_gemini_finalizer_omits_parameterless_tools_and_strips_defaults(self):
        payload = {
            "tools": [{
                "functionDeclarations": [
                    {
                        "name": "no_args",
                        "description": "No arguments",
                        "parameters": {
                            "type": "object",
                            "additionalProperties": False,
                            "properties": {},
                        },
                    },
                    {
                        "name": "with_args",
                        "description": "One argument",
                        "parameters": {
                            "type": "object",
                            "title": "Args",
                            "default": {},
                            "additionalProperties": False,
                            "properties": {
                                "mode": {"type": "string", "title": "Mode", "default": "auto"},
                            },
                        },
                    },
                ],
            }],
        }
        server.finalize_gemini_tools(payload)
        declarations = payload["tools"][0]["functionDeclarations"]
        self.assertNotIn("parameters", declarations[0])
        self.assertEqual(declarations[1]["parameters"], {
            "type": "object",
            "properties": {"mode": {"type": "string"}},
        })
        encoded = json.dumps(payload)
        for key in ("additionalProperties", "title", "default"):
            self.assertNotIn('"%s"' % key, encoded)

    def test_gemini_keeps_argument_names_that_match_schema_keywords(self):
        tools = [{
            "type": "function",
            "function": {
                "name": "set_wallpaper",
                "description": "Set a wallpaper",
                "parameters": {
                    "type": "object",
                    "additionalProperties": False,
                    "properties": {
                        "title": {"type": "string", "default": "My wallpaper"},
                        "default": {"type": "string"},
                    },
                },
            },
        }]
        gemini = server.resolve_provider_config({"provider": "gemini", "apiKey": "k"})
        _url, _headers, payload = server.build_provider_request(gemini, "s", "u", tools=tools)
        parameters = payload["tools"][0]["functionDeclarations"][0]["parameters"]
        self.assertEqual(parameters["properties"], {
            "title": {"type": "string"},
            "default": {"type": "string"},
        })

    def test_json_mode_requests_structured_provider_output(self):
        openai = server.resolve_provider_config({"provider": "openrouter", "apiKey": "k"})
        _url, _headers, payload = server.build_provider_request(openai, "s", "u", json_mode=True)
        self.assertEqual(payload["response_format"], {"type": "json_object"})

        gemini = server.resolve_provider_config({"provider": "gemini", "apiKey": "k"})
        _url, _headers, payload = server.build_provider_request(gemini, "s", "u", json_mode=True)
        self.assertEqual(payload["generationConfig"]["responseMimeType"], "application/json")

        anthropic = server.resolve_provider_config({"provider": "anthropic", "apiKey": "k"})
        _url, _headers, payload = server.build_provider_request(anthropic, "s", "u", json_mode=True)
        self.assertNotIn("response_format", payload)

    def test_tool_role_messages_are_preserved_for_openai(self):
        cfg = server.resolve_provider_config({"provider": "deepseek", "apiKey": "k"})
        messages = [
            {"role": "user", "content": "Buy and place a plant."},
            {
                "role": "assistant", "content": "",
                "tool_calls": [{
                    "id": "call_1", "type": "function",
                    "function": {"name": "buy_akea_item", "arguments": "{\"itemId\":\"plant\"}"},
                }],
            },
            {"role": "tool", "tool_call_id": "call_1", "name": "buy_akea_item", "content": "{\"ok\":true}"},
        ]
        _url, _headers, payload = server.build_provider_request(
            cfg, "sys", "ignored", messages=messages,
        )
        roles = [message["role"] for message in payload["messages"]]
        self.assertEqual(roles, ["system", "user", "assistant", "tool"])
        self.assertEqual(payload["messages"][2]["tool_calls"][0]["id"], "call_1")
        self.assertEqual(payload["messages"][3]["tool_call_id"], "call_1")

    def test_tool_calls_are_extracted_for_every_protocol(self):
        openai = server.extract_provider_tool_calls(
            {"protocol": "openai"},
            {"choices": [{"message": {"content": "", "tool_calls": [{
                "id": "call_1", "type": "function",
                "function": {"name": "decorate_room", "arguments": "{\"action\":\"place\"}"},
            }]}}]},
        )
        self.assertEqual(openai[0]["id"], "call_1")
        self.assertEqual(openai[0]["function"]["name"], "decorate_room")

        anthropic = server.extract_provider_tool_calls(
            {"protocol": "anthropic"},
            {"content": [{"type": "tool_use", "id": "tu_1", "name": "buy_akea_item", "input": {"itemId": "plant"}}]},
        )
        self.assertEqual(anthropic[0]["function"]["name"], "buy_akea_item")
        self.assertEqual(json.loads(anthropic[0]["function"]["arguments"]), {"itemId": "plant"})

        gemini = server.extract_provider_tool_calls(
            {"protocol": "gemini"},
            {"candidates": [{"content": {"parts": [{"functionCall": {"name": "decorate_room", "args": {"action": "place"}}}]}}]},
        )
        self.assertEqual(gemini[0]["function"]["name"], "decorate_room")

    def test_invalid_tool_arguments_are_flagged_instead_of_silently_dropped(self):
        calls = server.extract_provider_tool_calls(
            {"protocol": "openai"},
            {"choices": [{"message": {"content": "", "tool_calls": [{
                "id": "call_1", "type": "function",
                "function": {"name": "webapp_write_files", "arguments": '{"slug":"quiet-timer","files":['},
            }]}}]},
        )
        self.assertEqual(calls[0]["function"]["name"], "webapp_write_files")
        self.assertEqual(calls[0]["argumentsError"], server.TOOL_ARGUMENTS_ERROR)

    def test_streaming_tool_call_deltas_are_accumulated(self):
        lines = [
            b'data: {"choices":[{"delta":{"content":"Placing it. "}}]}\n',
            b'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"decorate_room","arguments":"{\\"itemId\\":\\"plan"}}]}}]}\n',
            b'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"t\\",\\"action\\":\\"place\\"}"}}]}}]}\n',
            b'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n',
            b'data: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15}}\n',
            b'data: [DONE]\n',
        ]
        text, calls, usage, finish_reason, reasoning = server.accumulate_openai_stream(io.BytesIO(b"".join(lines)))
        self.assertEqual(text, "Placing it. ")
        self.assertEqual(calls[0]["id"], "call_1")
        self.assertEqual(calls[0]["function"]["name"], "decorate_room")
        self.assertEqual(json.loads(calls[0]["function"]["arguments"]), {"itemId": "plant", "action": "place"})
        self.assertEqual(usage["total_tokens"], 15)
        self.assertEqual(finish_reason, "stop")
        self.assertEqual(reasoning, "")

    def test_streaming_truncation_records_the_length_finish_reason(self):
        lines = [
            b'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"webapp_write_files","arguments":"{\\"slug\\":\\"quiet-timer\\",\\"files\\":["}}]}}]}\n',
            b'data: {"choices":[{"delta":{},"finish_reason":"length"}]}\n',
            b'data: [DONE]\n',
        ]
        _text, calls, _usage, finish_reason, _reasoning = server.accumulate_openai_stream(io.BytesIO(b"".join(lines)))
        self.assertEqual(finish_reason, "length")
        normalized = server._normalize_tool_call(calls[0], 0)
        self.assertEqual(normalized["argumentsError"], server.TOOL_ARGUMENTS_ERROR)

    def test_finish_reason_is_extracted_for_every_protocol(self):
        self.assertEqual(server.extract_provider_finish_reason(
            {"protocol": "openai"}, {"choices": [{"finish_reason": "length"}]}), "length")
        self.assertEqual(server.extract_provider_finish_reason(
            {"protocol": "anthropic"}, {"stop_reason": "max_tokens"}), "max_tokens")
        self.assertEqual(server.extract_provider_finish_reason(
            {"protocol": "gemini"}, {"candidates": [{"finishReason": "MAX_TOKENS"}]}), "MAX_TOKENS")

    def test_provider_reported_usage_is_normalized(self):
        openai = server.extract_provider_usage(
            {"protocol": "openai"},
            {"usage": {"prompt_tokens": 120, "completion_tokens": 30, "total_tokens": 150}},
        )
        self.assertEqual(openai, {"prompt": 120, "completion": 30, "total": 150, "cached": 0})

        anthropic = server.extract_provider_usage(
            {"protocol": "anthropic"},
            {"usage": {"input_tokens": 80, "output_tokens": 20}},
        )
        self.assertEqual(anthropic, {"prompt": 80, "completion": 20, "total": 100, "cached": 0})

        gemini = server.extract_provider_usage(
            {"protocol": "gemini"},
            {"usageMetadata": {"promptTokenCount": 50, "candidatesTokenCount": 10, "totalTokenCount": 60}},
        )
        self.assertEqual(gemini, {"prompt": 50, "completion": 10, "total": 60, "cached": 0})

        ollama = server.extract_provider_usage(
            {"protocol": "openai"},
            {"prompt_eval_count": 9, "eval_count": 3},
        )
        self.assertEqual(ollama, {"prompt": 9, "completion": 3, "total": 12, "cached": 0})

    def test_cached_prompt_tokens_are_normalized_for_every_provider(self):
        openai = server.extract_provider_usage(
            {"protocol": "openai"},
            {"usage": {
                "prompt_tokens": 1000, "completion_tokens": 50, "total_tokens": 1050,
                "prompt_tokens_details": {"cached_tokens": 768},
            }},
        )
        self.assertEqual(openai["cached"], 768)

        deepseek = server.extract_provider_usage(
            {"protocol": "openai"},
            {"usage": {
                "prompt_tokens": 900, "completion_tokens": 40, "total_tokens": 940,
                "prompt_cache_hit_tokens": 640, "prompt_cache_miss_tokens": 260,
            }},
        )
        self.assertEqual(deepseek["cached"], 640)

        anthropic = server.extract_provider_usage(
            {"protocol": "anthropic"},
            {"usage": {
                "input_tokens": 1200, "output_tokens": 60, "total_tokens": 1260,
                "cache_read_input_tokens": 1024, "cache_creation_input_tokens": 128,
            }},
        )
        self.assertEqual(anthropic["cached"], 1024)
        self.assertEqual(anthropic["cacheWrite"], 128)
        self.assertEqual(anthropic["prompt"], 2352)

        gemini = server.extract_provider_usage(
            {"protocol": "gemini"},
            {"usageMetadata": {
                "promptTokenCount": 1500, "candidatesTokenCount": 80,
                "totalTokenCount": 1580, "cachedContentTokenCount": 1100,
            }},
        )
        self.assertEqual(gemini["cached"], 1100)

    def test_anthropic_cache_control_marks_the_stable_prefix(self):
        cfg = server.resolve_provider_config({"provider": "anthropic", "apiKey": "k"})
        _url, _headers, payload = server.build_provider_request(
            cfg, "STATIC SYSTEM", "hello",
            stable_context="WORKSPACE REPO MAP\n- app.py -> def main",
            cache_prompts=True,
        )
        self.assertIsInstance(payload["system"], list)
        self.assertEqual(payload["system"][0]["text"], "STATIC SYSTEM")
        self.assertEqual(payload["system"][1]["text"], "WORKSPACE REPO MAP\n- app.py -> def main")
        self.assertEqual(payload["system"][0]["cache_control"], {"type": "ephemeral"})
        self.assertEqual(payload["system"][1]["cache_control"], {"type": "ephemeral"})

    def test_openai_compatible_stable_context_follows_the_system_prompt(self):
        cfg = server.resolve_provider_config({"provider": "deepseek", "apiKey": "k"})
        _url, _headers, payload = server.build_provider_request(
            cfg, "STATIC SYSTEM", "hello",
            stable_context="WORKSPACE REPO MAP\n- app.py -> def main",
        )
        self.assertEqual(payload["messages"][0]["role"], "system")
        self.assertTrue(payload["messages"][0]["content"].startswith("STATIC SYSTEM"))
        self.assertIn("WORKSPACE REPO MAP", payload["messages"][0]["content"])
        self.assertEqual(payload["messages"][1]["role"], "user")

    def test_missing_provider_usage_is_not_estimated(self):
        self.assertIsNone(server.extract_provider_usage(
            {"protocol": "openai"},
            {"choices": [{"message": {"content": "hello"}}]},
        ))
        self.assertIsNone(server.extract_provider_usage({"protocol": "gemini"}, {"candidates": []}))


class ProviderVisionTests(unittest.TestCase):
    """Inline images (browser screenshots) reach each provider wire format."""

    DATA_URL = "data:image/png;base64,AAAA"
    MESSAGES = [
        {"role": "tool", "tool_call_id": "call_1", "name": "browser_screenshot",
         "content": '{"ok":true}', "images": [DATA_URL]},
        {"role": "user", "content": "what does the page look like?", "images": [DATA_URL]},
    ]

    def test_openai_messages_use_image_url_content_parts(self):
        cfg = server.resolve_provider_config({"provider": "deepseek", "apiKey": "k"})
        _url, _headers, payload = server.build_provider_request(
            cfg, "sys", "u", messages=self.MESSAGES)
        tool = next(message for message in payload["messages"] if message["role"] == "tool")
        # Tool turns stay text-only; their images replay as the next user turn.
        self.assertEqual(tool["content"], '{"ok":true}')
        self.assertNotIn("images", tool)
        user_turns = [message for message in payload["messages"] if message["role"] == "user"]
        self.assertEqual(user_turns[0]["content"][0]["type"], "text")
        self.assertEqual(
            user_turns[0]["content"][1],
            {"type": "image_url", "image_url": {"url": self.DATA_URL}},
        )
        self.assertEqual(user_turns[1]["content"][0], {
            "type": "text", "text": "what does the page look like?",
        })
        self.assertEqual(
            user_turns[1]["content"][1],
            {"type": "image_url", "image_url": {"url": self.DATA_URL}},
        )

    def test_anthropic_tool_results_and_user_turns_carry_image_blocks(self):
        cfg = server.resolve_provider_config({
            "provider": "custom", "kind": "anthropic", "baseUrl": "https://example.com",
            "model": "claude", "requiresKey": "false",
        })
        _url, _headers, payload = server.build_provider_request(
            cfg, "sys", "u", messages=self.MESSAGES)
        # Tool results and the following user turn merge into one user message.
        turn = payload["messages"][0]
        self.assertEqual(turn["role"], "user")
        result = turn["content"][0]
        self.assertEqual(result["type"], "tool_result")
        self.assertEqual(result["content"][0], {"type": "text", "text": '{"ok":true}'})
        self.assertEqual(result["content"][1], {
            "type": "image",
            "source": {"type": "base64", "media_type": "image/png", "data": "AAAA"},
        })
        self.assertEqual(turn["content"][1], {"type": "text", "text": "what does the page look like?"})
        self.assertEqual(turn["content"][2]["type"], "image")
        self.assertEqual(turn["content"][2]["source"]["data"], "AAAA")

    def test_gemini_tool_results_and_user_turns_carry_inline_data(self):
        cfg = server.resolve_provider_config({"provider": "gemini", "apiKey": "k"})
        _url, _headers, payload = server.build_provider_request(
            cfg, "sys", "u", messages=self.MESSAGES)
        parts = payload["contents"][0]["parts"]
        self.assertIn("functionResponse", parts[0])
        self.assertEqual(parts[1], {
            "inline_data": {"mime_type": "image/png", "data": "AAAA"},
        })
        self.assertEqual(parts[2], {"text": "what does the page look like?"})
        self.assertEqual(parts[3], {
            "inline_data": {"mime_type": "image/png", "data": "AAAA"},
        })

    def test_non_image_payloads_are_untouched(self):
        cfg = server.resolve_provider_config({"provider": "deepseek", "apiKey": "k"})
        _url, _headers, payload = server.build_provider_request(
            cfg, "sys", "u", messages=[{"role": "user", "content": "hi"}])
        self.assertEqual(payload["messages"][1], {"role": "user", "content": "hi"})

    def test_junk_and_oversized_images_are_dropped(self):
        self.assertIsNone(server._split_data_image("data:text/html;base64,AAAA"))
        self.assertIsNone(server._split_data_image("https://example.com/a.png"))
        self.assertIsNone(server._split_data_image("data:image/png;base64,"))
        keep = server._message_images({"images": ["data:image/jpg;base64,BBBB", "nope"]})
        self.assertEqual(keep, [("image/jpeg", "BBBB")])
        many = server._message_images({"images": [self.DATA_URL] * 9})
        self.assertEqual(len(many), 4)


class ProviderKeyArchiveTests(unittest.TestCase):
    def test_switching_providers_keeps_each_provider_key(self):
        gemini = server.resolve_provider_config({"provider": "gemini", "apiKey": "gem-key"})
        self.assertEqual(gemini["apiKeys"], {"gemini": "gem-key"})

        openrouter = server.resolve_provider_config(
            {"provider": "openrouter", "apiKey": "or-key"}, gemini,
        )
        self.assertEqual(openrouter["apiKey"], "or-key")
        self.assertEqual(openrouter["apiKeys"]["gemini"], "gem-key")
        self.assertEqual(openrouter["apiKeys"]["openrouter"], "or-key")
        self.assertEqual(
            server.provider_saved_provider_ids(openrouter), ["gemini", "openrouter"],
        )

        back = server.resolve_provider_config({"provider": "gemini"}, openrouter)
        self.assertEqual(back["provider"], "gemini")
        self.assertEqual(back["apiKey"], "gem-key")
        self.assertEqual(back["apiKeys"]["openrouter"], "or-key")

    def test_legacy_single_key_is_migrated_into_the_archive(self):
        legacy = {
            "provider": "deepseek", "protocol": "openai", "kind": "openai",
            "baseUrl": "https://api.deepseek.com", "model": "deepseek-flash",
            "apiKey": "old-deepseek-key", "requiresKey": True,
        }
        switched = server.resolve_provider_config(
            {"provider": "groq", "apiKey": "groq-key"}, legacy,
        )
        self.assertEqual(switched["apiKeys"], {
            "deepseek": "old-deepseek-key", "groq": "groq-key",
        })
        back = server.resolve_provider_config({"provider": "deepseek"}, switched)
        self.assertEqual(back["apiKey"], "old-deepseek-key")

    def test_new_provider_without_any_saved_key_still_requires_a_key(self):
        gemini = server.resolve_provider_config({"provider": "gemini", "apiKey": "gem-key"})
        with self.assertRaises(ValueError):
            server.resolve_provider_config({"provider": "openrouter"}, gemini)

    def test_custom_endpoint_keys_are_archived_per_base_url(self):
        first = server.resolve_provider_config({
            "provider": "custom", "kind": "openai",
            "baseUrl": "https://a.example/v1", "model": "model-a", "apiKey": "key-a",
        })
        second = server.resolve_provider_config({
            "provider": "custom", "kind": "openai",
            "baseUrl": "https://b.example/v1", "model": "model-b", "apiKey": "key-b",
        }, first)
        back = server.resolve_provider_config({
            "provider": "custom", "kind": "openai",
            "baseUrl": "https://a.example/v1", "model": "model-a",
        }, second)
        self.assertEqual(back["apiKey"], "key-a")
        self.assertEqual(
            server.provider_key_slot("custom", "https://a.example/v1"),
            "custom:https://a.example/v1",
        )
        self.assertNotEqual(
            server.provider_key_slot("custom", "https://a.example/v1"),
            server.provider_key_slot("custom", "https://b.example/v1"),
        )

    def test_keyless_provider_does_not_reuse_an_archived_key(self):
        gemini = server.resolve_provider_config({"provider": "gemini", "apiKey": "gem-key"})
        ollama = server.resolve_provider_config({"provider": "ollama"}, gemini)
        self.assertEqual(ollama["apiKey"], "")
        self.assertEqual(ollama["apiKeys"]["gemini"], "gem-key")


class ProviderErrorTests(unittest.TestCase):
    @staticmethod
    def http_error(status, body):
        return urllib.error.HTTPError(
            "https://api.deepseek.com/chat/completions",
            status,
            "error",
            {},
            io.BytesIO(body if isinstance(body, bytes) else json.dumps(body).encode()),
        )

    def test_payment_required_explains_empty_balance(self):
        failure = server.provider_error_details(self.http_error(
            402,
            {"error": {"message": "Insufficient Balance", "type": "unknown_error"}},
        ))
        self.assertEqual(failure["code"], "PROVIDER_PAYMENT_REQUIRED")
        self.assertEqual(failure["status"], 402)
        self.assertIn("provider balance is empty (402)", failure["message"])
        self.assertIn("Insufficient Balance", failure["message"])

    def test_rate_limit_and_auth_are_labelled(self):
        limited = server.provider_error_details(self.http_error(
            429, {"error": {"message": "Rate limit exceeded"}},
        ))
        self.assertEqual(limited["code"], "PROVIDER_RATE_LIMITED")
        self.assertIn("Rate limit exceeded", limited["message"])

        rejected = server.provider_error_details(self.http_error(
            401, {"error": {"message": "Authentication Fails"}},
        ))
        self.assertEqual(rejected["code"], "PROVIDER_AUTH")
        self.assertIn("provider rejected the API key (401)", rejected["message"])

    def test_non_json_and_unknown_status_are_tolerated(self):
        failure = server.provider_error_details(self.http_error(500, b"upstream exploded"))
        self.assertEqual(failure["code"], "PROVIDER_ERROR")
        self.assertEqual(failure["status"], 500)
        self.assertIn("upstream exploded", failure["message"])

    def test_missing_body_still_returns_a_message(self):
        failure = server.provider_error_details(self.http_error(402, b""))
        self.assertEqual(failure["message"], "provider balance is empty (402)")


class ProviderTimeoutTests(unittest.TestCase):
    def test_provider_calls_get_a_five_minute_budget(self):
        # Slow-thinking models reason for minutes before the first token; a 60s
        # socket timeout aborted them mid-thought.
        self.assertEqual(server.PROVIDER_TIMEOUT_SECONDS, 300)
        self.assertIn("300s", server.PROVIDER_TIMEOUT_MESSAGE)
        chat_source = (Path(__file__).resolve().parent.parent / "server.py").read_text()
        self.assertNotIn("timeout=60) as response", chat_source)
        self.assertIn("timeout=PROVIDER_TIMEOUT_SECONDS", chat_source)

    def test_call_provider_text_maps_a_socket_timeout_to_a_readable_error(self):
        cfg = {"protocol": "openai", "baseUrl": "https://api.example.com/v1", "model": "m", "apiKey": "k"}
        with mock.patch.object(server, "build_provider_request", return_value=("https://x", {}, {})), \
                mock.patch.object(server.urlrequest, "urlopen", side_effect=socket.timeout("timed out")):
            with self.assertRaises(RuntimeError) as caught:
                server.call_provider_text(cfg, "sys", "user")
        self.assertEqual(str(caught.exception), server.PROVIDER_TIMEOUT_MESSAGE)

    def test_stream_idle_timeout_raises_the_readable_message(self):
        class StallingStream:
            def __iter__(self):
                return self

            def __next__(self):
                raise socket.timeout("timed out")

        with self.assertRaises(server.ProviderStreamTimeout) as caught:
            server.accumulate_openai_stream(StallingStream())
        self.assertEqual(str(caught.exception), server.PROVIDER_TIMEOUT_MESSAGE)

    def test_stream_survives_chunks_longer_than_sixty_seconds(self):
        # The socket timeout is an idle timeout that resets per chunk, so a
        # stream of reasoning/keep-alive lines is never cut off for total
        # duration.
        lines = [
            b'data: {"choices":[{"delta":{"reasoning_content":"thinking hard"}}]}\n',
            b'data: {"choices":[{"delta":{"content":"done"}}]}\n',
            b'data: [DONE]\n',
        ]
        text, calls, usage, finish_reason, reasoning = server.accumulate_openai_stream(io.BytesIO(b"".join(lines)))
        self.assertEqual(text, "done")
        self.assertEqual(reasoning, "thinking hard")
        self.assertEqual(calls, [])
        self.assertIsNone(usage)
        self.assertEqual(finish_reason, "")

    def test_chat_logs_owner_and_elapsed_on_socket_timeout(self):
        # A server-side socket timeout must name the AbortSignal owner and the
        # elapsed time so it can be told apart from a client-side abort.
        captured = []

        class FakeHandler(server.Handler):
            def __init__(self):
                self.headers = {
                    "X-ALand-Request-Owner": "heartbeat_request",
                    "X-ALand-Request-Start": "1700000000000",
                }

            def log_message(self, fmt, *args):
                captured.append(fmt % args if args else fmt)

            def _body_json(self):
                return {"user": "hello", "system": "sys"}

            def _json(self, code, obj, extra=None):
                self.response = (code, obj)

            def _err(self, code, message):
                self.response = (code, {"error": message})

        handler = FakeHandler()
        cfg = {"protocol": "openai", "baseUrl": "https://api.example.com/v1", "model": "m", "apiKey": "k"}
        with mock.patch.object(server, "read_user_provider_config", return_value=cfg), \
                mock.patch.object(server.urlrequest, "urlopen", side_effect=socket.timeout("timed out")):
            handler._chat(cfg, user_id="u1")
        code, payload = handler.response
        self.assertEqual(code, 504)
        self.assertEqual(payload["code"], "PROVIDER_TIMEOUT")
        self.assertIn("server socket idle timeout after", payload["error"])
        joined = "\n".join(captured)
        self.assertIn("provider socket timeout", joined)
        self.assertIn("owner=heartbeat_request", joined)
        self.assertIn("client start header=1700000000000", joined)

    def test_chat_sends_diagnostic_headers_from_the_client(self):
        # The browser attaches the signal owner and start time to every LLM
        # request; the server reads them back for its log lines.
        source = (Path(__file__).resolve().parent.parent / "agent.js").read_text()
        self.assertIn("X-ALand-Request-Owner", source)
        self.assertIn("X-ALand-Request-Start", source)
        self.assertIn("ctrl.abort(ABORT_REASON_TIMEOUT)", source)
        self.assertNotIn("ctrl.abort()", source, "a bare .abort() hides the reason")


if __name__ == "__main__":
    unittest.main()
