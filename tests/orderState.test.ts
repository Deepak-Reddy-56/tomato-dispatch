import { describe, it } from "node:test";
import {allowedState} from "../src/modules/orders/orderState.js";
import assert from "node:assert/strict";
describe("allowedState", () =>{
    it("Allows PLACED to ACCEPTED", ()=>{
        assert.equal(allowedState("PLACED", "ACCEPTED"), true);
    });

    it("Doesnt Allow PLACED TO READY", ()=>{
        assert.equal(allowedState("PLACED", "READY"), false);
    });

    it("Allows READY TO PICKED_UP", ()=>{
        assert.equal(allowedState("READY", "PICKED_UP"), true);
    });

    it("Allows PICKED_UP TO DELIVERED", ()=>{
        assert.equal(allowedState("PICKED_UP", "DELIVERED"), true);
    });

    it("Allows ACCEPTED TO READY", ()=>{
        assert.equal(allowedState("ACCEPTED", "READY"), true);
    });

    it("Allows READY TO CANCELLED", ()=>{
        assert.equal(allowedState("READY", "CANCELLED"), true);
    });
});