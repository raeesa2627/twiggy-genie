import asyncio
import os
import unittest
from unittest.mock import patch

os.environ["DB"] = ":memory:"
import core
import genie


class AgentSessionConcurrency(unittest.IsolatedAsyncioTestCase):
    async def exercise_parallel_turns(self, tokens, expected_max):
        active = 0
        maximum_active = 0
        started = 0
        all_started = asyncio.Event()
        release_turns = asyncio.Event()

        async def fake_turn(token, message, session_id):
            nonlocal active, maximum_active, started
            active += 1
            maximum_active = max(maximum_active, active)
            started += 1
            if started == len(tokens):
                all_started.set()
            try:
                await release_turns.wait()
                yield {"reply": message}
            finally:
                active -= 1

        with patch.object(genie, "agent_turn", side_effect=fake_turn):
            tasks = [asyncio.create_task(collect_agent(token, f"turn-{index}"))
                     for index, token in enumerate(tokens)]
            if expected_max == 1:
                await asyncio.sleep(0)
                self.assertEqual(started, 1)
            else:
                await asyncio.wait_for(all_started.wait(), timeout=2)
            release_turns.set()
            await asyncio.gather(*tasks)
        self.assertEqual(maximum_active, expected_max)

    async def test_same_users_turns_are_serialized(self):
        token = core.new_user("veg")
        await self.exercise_parallel_turns([token, token], expected_max=1)

    async def test_different_users_turns_can_run_concurrently(self):
        tokens = [core.new_user("veg"), core.new_user("veg")]
        await self.exercise_parallel_turns(tokens, expected_max=2)


async def collect_agent(token, message):
    return [event async for event in genie.agent(token, message)]


if __name__ == "__main__":
    unittest.main()
